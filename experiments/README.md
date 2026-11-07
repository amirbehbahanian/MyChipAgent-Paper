# Experiments

One folder per experiment. Run it with the installed app:

```
"%LOCALAPPDATA%\Programs\Pallas14\Pallas14.exe" --run experiments\<name>\run.json
```

## The run file

```json
{
  "name": "00-smoke",
  "prompt": "What the agent is asked to do.",
  "provider": "anthropic",
  "model": "claude-opus-5-5",
  "workspace": "workspace",
  "timeout_s": 3600
}
```

- `name` and `prompt` are required. The report is named after `name`.
- `provider` is `anthropic` or `openai`. Without it, the app's own setting is used.
- `model` overrides the app's model for that provider, for this run only.
- `workspace` is a folder relative to the run file; it is created if missing. The tools read
  from `<workspace>/<tool>/input/` and write to `<workspace>/<tool>/output/`. Without it, the
  app's own workspace is used.
- `timeout_s` stops the run after that many seconds (default 3600). A stopped run exits 2.
- The app's own settings are put back after the run.

## The report

`<name>.report.json` beside the run file:

| Field | Meaning |
|---|---|
| `ok` | The run ended on its own and in time |
| `provider`, `model`, `build`, `version`, `exe` | What ran it |
| `conversationId`, `sessionId` | The saved conversation in the app, and the vendor's own session id |
| `runMs`, `setupMs` | Wall-clock time of the run, and of starting the tools before it |
| `end` | `done`, `stopped`, `error` or `max_turns`, with a message when there is one |
| `cost` | The vendor's running totals: tokens, and dollars when the vendor reports them (Anthropic does, OpenAI does not) |
| `toolCalls` | Every tool call in order: name, time, whether it succeeded, the first line of its result |
| `toolErrors` | The failed calls, one line each |
| `files` | Files under the workspace's output folders written during the run |
| `reply` | The agent's full reply text |

## Reading the numbers

- Agent runs vary. Run each experiment more than once and report the spread.
- Time includes the engineering tools' own work (routing, solving), not just the model.
- Dollar cost is only reported on the Anthropic side; on the OpenAI side report tokens.
