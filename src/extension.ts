import * as vscode from "vscode";

type Paragraph = {
  range: vscode.Range;
  text: string;
};

type ParagraphSummary = {
  paragraph: Paragraph;
  summary: string;
};

const summariesByDoc = new Map<string, ParagraphSummary[]>();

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

  const refreshDecorations = (editor: vscode.TextEditor | undefined): void => {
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
    decorationType,
    vscode.window.onDidChangeActiveTextEditor((editor) => refreshDecorations(editor)),
    vscode.workspace.onDidChangeTextDocument((event) => {
      const key = event.document.uri.toString();
      if (summariesByDoc.has(key)) {
        summariesByDoc.delete(key);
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

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Matome: generating one-word summaries",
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

            try {
              const summary = await summarizeParagraph(paragraph.text);
              generated.push({ paragraph, summary });
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              void vscode.window.showErrorMessage(`Matome failed on paragraph ${index + 1}: ${message}`);
              return;
            }
          }

          summariesByDoc.set(editor.document.uri.toString(), generated);
          refreshDecorations(editor);

          void vscode.window.showInformationMessage(
            `Matome generated ${generated.length} paragraph summaries.`
          );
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
      void vscode.commands.executeCommand("editor.action.codeLens.refresh");
      void vscode.window.showInformationMessage("Matome summaries cleared.");
    }),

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

async function summarizeParagraph(paragraph: string): Promise<string> {
  const config = vscode.workspace.getConfiguration("matome.ai");
  const baseUrl = String(config.get("baseUrl") ?? "").replace(/\/$/, "");
  const apiKey = String(config.get("apiKey") ?? "").trim();
  const model = String(config.get("model") ?? "gpt-4o-mini");
  const systemPrompt = String(
    config.get("systemPrompt") ??
      "You summarize prose paragraphs in one single word. Return only one lowercase word, no punctuation."
  );

  if (!baseUrl || !apiKey || !model) {
    throw new Error("Missing matome.ai.baseUrl, matome.ai.apiKey, or matome.ai.model settings.");
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        { role: "system", content: systemPrompt },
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

  return sanitizeOneWord(raw);
}

function sanitizeOneWord(text: string): string {
  const firstToken = text
    .toLowerCase()
    .replace(/[\n\r]/g, " ")
    .replace(/[^\p{L}\p{N}\-\s]/gu, " ")
    .trim()
    .split(/\s+/)[0];

  return firstToken || "summary";
}
