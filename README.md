# Matome

AI-powered paragraph summaries for AsciiDoc in VS Code.

Matome helps you scan long prose quickly by generating a **single-sentence summary per paragraph**, then letting you collapse and navigate sections with minimal friction.

---

## ✨ What it does

- Generates **one-sentence summaries** for prose paragraphs in `.adoc` files
- Shows summaries:
  - inline (editor decorations)
  - in CodeLens (`Matome: ...`)
  - in the **Matome Outline** side panel
- Lets you quickly:
  - collapse current paragraph
  - uncollapse current paragraph
  - reveal paragraph from outline
  - clear all generated summaries
- Caches summaries per project for unchanged paragraphs to reduce repeated model calls

---

## 📦 Commands

- `Matome: Generate Paragraph Summaries`
- `Matome: Clear Summaries`
- `Matome: Collapse Current Paragraph`
- `Matome: Uncollapse Current Paragraph`
- `Matome: Reveal Paragraph`

---

## ⚙️ AI provider behavior

Matome chooses a provider in this order:

1. **OpenAI-compatible API** (if `matome.ai.apiKey` is set)
2. **VS Code Copilot model** (if API key is empty and `matome.ai.preferCopilot = true`)
3. **Placeholder summary** (if neither is available)

So if you’re signed into Copilot, you can use Matome **without adding an API key**.

---

## 🔧 Settings

| Setting | Default | Description |
|---|---:|---|
| `matome.ai.baseUrl` | `https://api.openai.com/v1` | Base URL for OpenAI-compatible APIs |
| `matome.ai.apiKey` | `""` | API key for OpenAI-compatible APIs |
| `matome.ai.model` | `gpt-4o-mini` | Model for OpenAI-compatible requests |
| `matome.ai.maxOutputTokens` | `4` | Max output tokens (lower = faster, shorter) |
| `matome.ai.copilotModel` | `""` | Optional Copilot model id/family preference (example: `gpt-4.1-mini`) |
| `matome.ai.preferCopilot` | `true` | Try Copilot when API key is empty |
| `matome.ai.systemPrompt` | `You summarize prose paragraphs in one concise sentence. Return only one sentence.` | Prompt used for summary generation |
| `matome.ai.placeholderSummary` | `summary unavailable` | Fallback text when no model can be used |

### Example `settings.json`

```json
{
  "matome.ai.preferCopilot": true,
  "matome.ai.copilotModel": "gpt-4.1-mini",
  "matome.ai.maxOutputTokens": 4,

  "matome.ai.baseUrl": "https://api.openai.com/v1",
  "matome.ai.apiKey": "",
  "matome.ai.model": "gpt-4o-mini"
}
```

---

## 🚀 Development

```bash
mise exec -- npm install
mise exec -- npm run compile
```

Then press `F5` in VS Code to launch an Extension Development Host.

### Package VSIX

```bash
mise exec -- npm run package
```

This creates `matome-<version>.vsix` in the project root.

---

## 🛠 Troubleshooting

### I only get placeholder summaries

- Make sure **either**:
  - `matome.ai.apiKey` is set for your API provider, **or**
  - you are signed into Copilot and `matome.ai.preferCopilot` is `true`
- Try clearing `matome.ai.copilotModel` to let Matome auto-pick an available model
- Run `Matome: Generate Paragraph Summaries` again and check warning messages for Copilot request failures

### Summaries feel too short or too long

- Tune `matome.ai.maxOutputTokens`
- Adjust `matome.ai.systemPrompt`

---

## 📄 License

MIT
