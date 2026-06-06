# Matome (VS Code extension)

Matome helps prose writers working in AsciiDoc.

It does two things:

1. Generates a **single-sentence AI summary per paragraph**.
2. Lets you quickly **collapse/uncollapse** paragraphs.

## Features

- `Matome: Generate Paragraph Summaries`
  - Scans the active `.adoc` file.
  - Treats prose blocks as paragraphs.
  - Calls an OpenAI-compatible API for each paragraph.
  - Caches summaries per project (project hash key) to avoid repeat AI calls for unchanged paragraphs.
  - Displays summaries inline and via CodeLens.
- `Matome: Collapse Current Paragraph`
- `Matome: Uncollapse Current Paragraph`
- `Matome: Clear Summaries`
- **Matome Outline** side panel in Explorer
  - Lists paragraph summaries as a navigable outline.
  - Click an item to jump to that paragraph.

## Configure AI

Set these VS Code settings:

- `matome.ai.baseUrl` (default: `https://api.openai.com/v1`)
- `matome.ai.apiKey`
- `matome.ai.model` (default: `gpt-4o-mini`)
- `matome.ai.maxOutputTokens` (default: `4`)
- `matome.ai.copilotModel` (optional, e.g. `gpt-4.1-mini`)
- `matome.ai.systemPrompt`
- `matome.ai.preferCopilot` (default: `true`)
- `matome.ai.placeholderSummary` (default: `summary unavailable`)

Example `settings.json`:

```json
{
  "matome.ai.baseUrl": "https://api.openai.com/v1",
  "matome.ai.apiKey": "YOUR_KEY",
  "matome.ai.model": "gpt-4o-mini",
  "matome.ai.maxOutputTokens": 4,
  "matome.ai.copilotModel": "gpt-4.1-mini",
  "matome.ai.placeholderSummary": "draft"
}
```

If `matome.ai.apiKey` is empty, Matome will first try your signed-in VS Code Copilot chat model (`matome.ai.preferCopilot = true`). You can force a faster Copilot model via `matome.ai.copilotModel` and keep `matome.ai.maxOutputTokens` low for quicker responses. If no Copilot model is available, it uses `matome.ai.placeholderSummary` for each paragraph.

## Develop locally

```bash
mise exec -- npm install
mise exec -- npm run compile
```

Then press `F5` in VS Code to start an Extension Development Host.

## Package

```bash
mise exec -- npm run package
```

This creates a `.vsix` file you can install.
