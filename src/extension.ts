import * as crypto from "crypto";
import * as vscode from "vscode";

type Paragraph = {
  range: vscode.Range;
  text: string;
};

type ParagraphSummary = {
  paragraph: Paragraph;
  summary: string;
};

type AiConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  maxOutputTokens: number;
};

type SummaryCache = Record<string, string>;

const summariesByDoc = new Map<string, ParagraphSummary[]>();
const CACHE_STORAGE_PREFIX = "matome.summaryCache.v1";

class MatomeOutlineItem extends vscode.TreeItem {
  constructor(
    public readonly documentUri: vscode.Uri,
    public readonly range: vscode.Range,
    summary: string,
    paragraphText: string,
    line: number,
    index: number
  ) {
    super(`${index}. ${summary}`, vscode.TreeItemCollapsibleState.None);

    this.description = `L${line}`;
    this.tooltip = new vscode.MarkdownString(`**${summary}**\n\n${paragraphText}`);
    this.command = {
      command: "matome.revealParagraph",
      title: "Reveal Paragraph",
      arguments: [documentUri, range]
    };
  }
}

class MatomeOutlineProvider implements vscode.TreeDataProvider<MatomeOutlineItem> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<MatomeOutlineItem | undefined>();
  readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  refresh(): void {
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }

  getTreeItem(element: MatomeOutlineItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: MatomeOutlineItem): MatomeOutlineItem[] {
    if (element) {
      return [];
    }

    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== "asciidoc") {
      return [];
    }

    const uri = editor.document.uri;
    const entries = summariesByDoc.get(uri.toString()) ?? [];

    return entries.map(
      (entry, index) =>
        new MatomeOutlineItem(
          uri,
          entry.paragraph.range,
          entry.summary,
          entry.paragraph.text,
          entry.paragraph.range.start.line + 1,
          index + 1
        )
    );
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const decorationType = vscode.window.createTextEditorDecorationType({
    after: {
      color: new vscode.ThemeColor("editorCodeLens.foreground"),
      margin: "0 0 0 1rem",
      fontStyle: "italic"
    },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
  });

  const lensProvider = vscode.languages.registerCodeLensProvider(
    { language: "asciidoc" },
    {
      provideCodeLenses(document) {
        const entries = summariesByDoc.get(document.uri.toString()) ?? [];
        const lenses: vscode.CodeLens[] = [];

        for (const entry of entries) {
          lenses.push(
            new vscode.CodeLens(entry.paragraph.range, {
              title: `Matome: ${entry.summary}`,
              command: "matome.collapseParagraph",
              arguments: [entry.paragraph.range]
            })
          );

          lenses.push(
            new vscode.CodeLens(entry.paragraph.range, {
              title: "Matome: uncollapse",
              command: "matome.uncollapseParagraph",
              arguments: [entry.paragraph.range]
            })
          );
        }

        return lenses;
      }
    }
  );

  const foldingProvider = vscode.languages.registerFoldingRangeProvider(
    { language: "asciidoc" },
    {
      provideFoldingRanges(document) {
        return extractParagraphs(document)
          .filter((paragraph) => paragraph.range.start.line < paragraph.range.end.line)
          .map(
            (paragraph) =>
              new vscode.FoldingRange(
                paragraph.range.start.line,
                paragraph.range.end.line,
                vscode.FoldingRangeKind.Region
              )
          );
      }
    }
  );

  const outlineProvider = new MatomeOutlineProvider();
  const outlineView = vscode.window.createTreeView("matome.outline", {
    treeDataProvider: outlineProvider,
    showCollapseAll: false
  });

  const refreshDecorations = (editor: vscode.TextEditor | undefined): void => {
    outlineProvider.refresh();

    if (!editor || editor.document.languageId !== "asciidoc") {
      return;
    }

    const entries = summariesByDoc.get(editor.document.uri.toString()) ?? [];
    const decorations: vscode.DecorationOptions[] = entries.map((entry) => ({
      range: entry.paragraph.range,
      renderOptions: {
        after: {
          contentText: `⟨${entry.summary}⟩`
        }
      }
    }));

    editor.setDecorations(decorationType, decorations);
    void vscode.commands.executeCommand("editor.action.codeLens.refresh");
  };

  context.subscriptions.push(
    lensProvider,
    foldingProvider,
    outlineView,
    decorationType,
    vscode.window.onDidChangeActiveTextEditor((editor) => refreshDecorations(editor)),
    vscode.workspace.onDidChangeTextDocument((event) => {
      const key = event.document.uri.toString();
      if (summariesByDoc.has(key)) {
        summariesByDoc.delete(key);
        outlineProvider.refresh();

        const editor = vscode.window.visibleTextEditors.find(
          (value) => value.document.uri.toString() === key
        );
        if (editor) {
          editor.setDecorations(decorationType, []);
          void vscode.window.showInformationMessage(
            "Matome cleared summaries for edited document. Run Generate Paragraph Summaries again."
          );
        }
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("matome.generateSummaries", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== "asciidoc") {
        void vscode.window.showErrorMessage("Matome works on AsciiDoc files.");
        return;
      }

      const paragraphs = extractParagraphs(editor.document);
      if (paragraphs.length === 0) {
        void vscode.window.showInformationMessage("No prose paragraphs found.");
        return;
      }

      const placeholderSummary = getPlaceholderSummary();

      let aiConfig: AiConfig | undefined;
      try {
        aiConfig = getAiConfigOrUndefined();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(message);
        return;
      }

      const summaryCache = await loadProjectSummaryCache(context, editor.document);
      let cacheUpdated = false;
      let cacheHits = 0;
      let copilotCount = 0;
      let placeholderCount = 0;
      let firstCopilotError: string | undefined;

      const systemPrompt = getSystemPrompt();
      const maxOutputTokens = getMaxOutputTokens();
      const copilotEnabled = getPreferCopilot();
      const copilotModel = !aiConfig && copilotEnabled ? await getCopilotModelOrUndefined() : undefined;
      const copilotProviderIdentity = `copilot:${copilotModel?.id ?? "default"}`;

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Matome: generating one-sentence summaries",
          cancellable: true
        },
        async (progress, token) => {
          const generated: ParagraphSummary[] = [];

          for (let index = 0; index < paragraphs.length; index += 1) {
            if (token.isCancellationRequested) {
              break;
            }

            const paragraph = paragraphs[index];
            progress.report({
              message: `${index + 1}/${paragraphs.length}`,
              increment: 100 / paragraphs.length
            });

            if (!aiConfig) {
              const copilotCacheKey = getParagraphCacheKey(
                paragraph.text,
                copilotProviderIdentity,
                systemPrompt
              );

              if (summaryCache[copilotCacheKey]) {
                cacheHits += 1;
                generated.push({ paragraph, summary: summaryCache[copilotCacheKey] });
                continue;
              }

              if (copilotModel) {
                try {
                  const summary = await summarizeParagraphWithCopilot(
                    paragraph.text,
                    systemPrompt,
                    copilotModel,
                    maxOutputTokens,
                    token
                  );

                  copilotCount += 1;
                  generated.push({ paragraph, summary });
                  summaryCache[copilotCacheKey] = summary;
                  cacheUpdated = true;
                  continue;
                } catch (error) {
                  if (!firstCopilotError) {
                    firstCopilotError = error instanceof Error ? error.message : String(error);
                  }
                  // fall through to placeholder when Copilot request fails
                }
              }

              placeholderCount += 1;
              generated.push({ paragraph, summary: placeholderSummary });
              continue;
            }

            const paragraphCacheKey = getParagraphCacheKey(
              paragraph.text,
              `openai:${aiConfig.baseUrl}:${aiConfig.model}`,
              aiConfig.systemPrompt
            );

            if (summaryCache[paragraphCacheKey]) {
              cacheHits += 1;
              generated.push({ paragraph, summary: summaryCache[paragraphCacheKey] });
              continue;
            }

            try {
              const summary = await summarizeParagraph(paragraph.text, aiConfig);
              generated.push({ paragraph, summary });
              summaryCache[paragraphCacheKey] = summary;
              cacheUpdated = true;
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              void vscode.window.showErrorMessage(`Matome failed on paragraph ${index + 1}: ${message}`);
              return;
            }
          }

          if (cacheUpdated) {
            await saveProjectSummaryCache(context, editor.document, summaryCache);
          }

          summariesByDoc.set(editor.document.uri.toString(), generated);
          refreshDecorations(editor);

          const sourceInfo = aiConfig
            ? `${cacheHits} from cache`
            : `${copilotCount} Copilot, ${cacheHits} from cache, ${placeholderCount} placeholders`;

          void vscode.window.showInformationMessage(
            `Matome generated ${generated.length} paragraph summaries (${sourceInfo}).`
          );

          if (!aiConfig && placeholderCount > 0 && firstCopilotError) {
            void vscode.window.showWarningMessage(
              `Matome used placeholders because Copilot requests failed: ${firstCopilotError}`
            );
          }
        }
      );
    }),

    vscode.commands.registerCommand("matome.clearSummaries", () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        return;
      }

      summariesByDoc.delete(editor.document.uri.toString());
      editor.setDecorations(decorationType, []);
      outlineProvider.refresh();
      void vscode.commands.executeCommand("editor.action.codeLens.refresh");
      void vscode.window.showInformationMessage("Matome summaries cleared.");
    }),

    vscode.commands.registerCommand(
      "matome.revealParagraph",
      async (documentUriArg?: vscode.Uri, rangeArg?: vscode.Range) => {
        const editor = vscode.window.activeTextEditor;
        const targetUri = documentUriArg ?? editor?.document.uri;

        if (!targetUri) {
          return;
        }

        const document = await vscode.workspace.openTextDocument(targetUri);
        const openedEditor = await vscode.window.showTextDocument(document, { preview: false });

        const range = rangeArg ?? getParagraphAtCursor(openedEditor);
        if (!range) {
          return;
        }

        openedEditor.selection = new vscode.Selection(range.start, range.start);
        openedEditor.revealRange(range, vscode.TextEditorRevealType.InCenter);
      }
    ),

    vscode.commands.registerCommand("matome.collapseParagraph", async (rangeArg?: vscode.Range) => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        return;
      }

      const range = rangeArg ?? getParagraphAtCursor(editor);
      if (!range) {
        void vscode.window.showInformationMessage("No paragraph found at cursor.");
        return;
      }

      editor.selection = new vscode.Selection(range.start, range.start);
      await vscode.commands.executeCommand("editor.fold", { selectionLines: [range.start.line] });
    }),

    vscode.commands.registerCommand("matome.uncollapseParagraph", async (rangeArg?: vscode.Range) => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        return;
      }

      const range = rangeArg ?? getParagraphAtCursor(editor);
      if (!range) {
        void vscode.window.showInformationMessage("No paragraph found at cursor.");
        return;
      }

      editor.selection = new vscode.Selection(range.start, range.start);
      await vscode.commands.executeCommand("editor.unfold", { selectionLines: [range.start.line] });
    })
  );
}

export function deactivate(): void {
  summariesByDoc.clear();
}

function extractParagraphs(document: vscode.TextDocument): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let startLine: number | null = null;
  const buffer: string[] = [];

  const flush = (endLineExclusive: number): void => {
    if (startLine === null || buffer.length === 0) {
      startLine = null;
      buffer.length = 0;
      return;
    }

    const text = buffer.join(" ").replace(/\s+/g, " ").trim();
    if (text.length > 0) {
      const range = new vscode.Range(
        new vscode.Position(startLine, 0),
        new vscode.Position(endLineExclusive - 1, document.lineAt(endLineExclusive - 1).text.length)
      );

      paragraphs.push({
        range,
        text
      });
    }

    startLine = null;
    buffer.length = 0;
  };

  for (let lineNumber = 0; lineNumber < document.lineCount; lineNumber += 1) {
    const line = document.lineAt(lineNumber).text;

    if (line.trim().length === 0 || isAsciiDocStructuralLine(line)) {
      flush(lineNumber);
      continue;
    }

    if (startLine === null) {
      startLine = lineNumber;
    }

    buffer.push(line.trim());
  }

  flush(document.lineCount);
  return paragraphs;
}

function isAsciiDocStructuralLine(line: string): boolean {
  const trimmed = line.trim();

  return (
    /^=+\s/.test(trimmed) ||
    /^\[.*\]$/.test(trimmed) ||
    /^:.*:$/.test(trimmed) ||
    /^\/\//.test(trimmed) ||
    /^\*+\s/.test(trimmed) ||
    /^\-\s/.test(trimmed) ||
    /^\.\s/.test(trimmed) ||
    /^\|===/.test(trimmed) ||
    /^----$/.test(trimmed) ||
    /^\+{4}$/.test(trimmed)
  );
}

function getParagraphAtCursor(editor: vscode.TextEditor): vscode.Range | undefined {
  const cursorLine = editor.selection.active.line;

  const cached = summariesByDoc.get(editor.document.uri.toString()) ?? [];
  const found = cached.find(
    (entry) =>
      entry.paragraph.range.start.line <= cursorLine && entry.paragraph.range.end.line >= cursorLine
  );

  if (found) {
    return found.paragraph.range;
  }

  const paragraphs = extractParagraphs(editor.document);
  return paragraphs.find((paragraph) => {
    return paragraph.range.start.line <= cursorLine && paragraph.range.end.line >= cursorLine;
  })?.range;
}

async function summarizeParagraph(paragraph: string, aiConfig: AiConfig): Promise<string> {
  const response = await fetch(`${aiConfig.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${aiConfig.apiKey}`
    },
    body: JSON.stringify({
      model: aiConfig.model,
      temperature: 0,
      max_tokens: aiConfig.maxOutputTokens,
      messages: [
        { role: "system", content: aiConfig.systemPrompt },
        { role: "user", content: paragraph }
      ]
    })
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`AI request failed (${response.status}): ${body}`);
  }

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };

  const raw = json.choices?.[0]?.message?.content?.trim() ?? "";
  if (!raw) {
    throw new Error("AI response did not contain summary text.");
  }

  return sanitizeOneSentence(raw);
}

function getAiConfigOrUndefined(): AiConfig | undefined {
  const config = vscode.workspace.getConfiguration("matome.ai");
  const baseUrl = String(config.get("baseUrl") ?? "").replace(/\/$/, "");
  const apiKey = String(config.get("apiKey") ?? "").trim();
  const model = String(config.get("model") ?? "gpt-4o-mini");
  const systemPrompt = getSystemPrompt();
  const maxOutputTokens = getMaxOutputTokens();

  if (!apiKey) {
    return undefined;
  }

  if (!baseUrl || !model) {
    throw new Error("Missing matome.ai.baseUrl or matome.ai.model settings.");
  }

  return {
    baseUrl,
    apiKey,
    model,
    systemPrompt,
    maxOutputTokens
  };
}

function getSystemPrompt(): string {
  const config = vscode.workspace.getConfiguration("matome.ai");
  return String(
    config.get("systemPrompt") ??
      "You summarize prose paragraphs in one concise sentence. Return only one sentence."
  );
}

function getPreferCopilot(): boolean {
  const config = vscode.workspace.getConfiguration("matome.ai");
  return Boolean(config.get("preferCopilot") ?? true);
}

async function getCopilotModelOrUndefined(): Promise<any | undefined> {
  const lmApi = (vscode as any).lm;
  if (!lmApi?.selectChatModels) {
    return undefined;
  }

  const preferredModel = getCopilotModelPreference();
  if (preferredModel) {
    const preferredById = await lmApi.selectChatModels({ vendor: "copilot", id: preferredModel });
    if (Array.isArray(preferredById) && preferredById.length > 0) {
      return preferredById[0];
    }

    const preferredByFamily = await lmApi.selectChatModels({ vendor: "copilot", family: preferredModel });
    if (Array.isArray(preferredByFamily) && preferredByFamily.length > 0) {
      return preferredByFamily[0];
    }
  }

  const copilotModels = await lmApi.selectChatModels({ vendor: "copilot" });
  if (Array.isArray(copilotModels) && copilotModels.length > 0) {
    const fastModel =
      copilotModels.find((model: any) => /mini|haiku|flash|fast|3\.5/i.test(`${model?.id} ${model?.family} ${model?.name}`)) ??
      copilotModels[0];

    return fastModel;
  }

  const anyModels = await lmApi.selectChatModels();
  if (Array.isArray(anyModels) && anyModels.length > 0) {
    return anyModels[0];
  }

  return undefined;
}

async function summarizeParagraphWithCopilot(
  paragraph: string,
  systemPrompt: string,
  model: any,
  maxOutputTokens: number,
  token: vscode.CancellationToken
): Promise<string> {
  const lmChatMessage = (vscode as any).LanguageModelChatMessage;
  const prompt = `${systemPrompt}\n\nParagraph:\n${paragraph}\n\nReturn only one concise sentence.`;

  const messages = lmChatMessage?.User ? [lmChatMessage.User(prompt)] : [{ role: "user", content: prompt }];

  const response = await model.sendRequest(
    messages,
    {
      justification: "Generate a one-sentence summary for the current paragraph."
    },
    token
  );

  let raw = "";
  for await (const chunk of response.text) {
    raw += typeof chunk === "string" ? chunk : String(chunk?.value ?? "");
  }

  if (!raw.trim()) {
    throw new Error("Copilot response did not contain summary text.");
  }

  return sanitizeOneSentence(raw);
}

function getCopilotModelPreference(): string {
  const config = vscode.workspace.getConfiguration("matome.ai");
  return String(config.get("copilotModel") ?? "").trim();
}

function getMaxOutputTokens(): number {
  const config = vscode.workspace.getConfiguration("matome.ai");
  const value = Number(config.get("maxOutputTokens") ?? 4);

  if (!Number.isFinite(value)) {
    return 4;
  }

  return Math.max(1, Math.floor(value));
}

function getPlaceholderSummary(): string {
  const config = vscode.workspace.getConfiguration("matome.ai");
  const value = String(config.get("placeholderSummary") ?? "summary unavailable").trim();
  return sanitizeOneSentence(value);
}

async function loadProjectSummaryCache(
  context: vscode.ExtensionContext,
  document: vscode.TextDocument
): Promise<SummaryCache> {
  const key = getProjectSummaryCacheStorageKey(document);
  return context.globalState.get<SummaryCache>(key) ?? {};
}

async function saveProjectSummaryCache(
  context: vscode.ExtensionContext,
  document: vscode.TextDocument,
  cache: SummaryCache
): Promise<void> {
  const key = getProjectSummaryCacheStorageKey(document);
  await context.globalState.update(key, cache);
}

function getProjectSummaryCacheStorageKey(document: vscode.TextDocument): string {
  const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
  const projectIdentity = workspaceFolder?.uri.toString() ?? document.uri.toString();
  const projectHash = sha256(projectIdentity).slice(0, 16);

  return `${CACHE_STORAGE_PREFIX}.${projectHash}`;
}

function getParagraphCacheKey(
  paragraph: string,
  providerIdentity: string,
  systemPrompt: string
): string {
  return sha256(`${providerIdentity}|${systemPrompt}|${paragraph}`);
}

function sha256(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function sanitizeOneSentence(text: string): string {
  const normalized = text.replace(/[\n\r]+/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) {
    return "Summary unavailable.";
  }

  const sentenceMatch = normalized.match(/(.+?[.!?])(?:\s|$)/);
  const firstSentence = (sentenceMatch?.[1] ?? normalized)
    .trim()
    .replace(/^['"“”‘’]+|['"“”‘’]+$/g, "");

  if (!firstSentence) {
    return "Summary unavailable.";
  }

  return /[.!?]$/.test(firstSentence) ? firstSentence : `${firstSentence}.`;
}
