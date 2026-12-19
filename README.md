# Orchestrator for BB

[Руководство на русском](README.ru.md) · [Installation](#installation) · [Origins](#origins) · [Development](#development)

Give a task to one Codex conversation in [BB](https://github.com/get-bb/bb). The coordinator can answer directly, assign work in parallel, ask for an independent check or bring a decision back to you. The board keeps the assignments, evidence and accepted files together.

**Version 0.7.2** is an experimental Windows plugin. The interface and built-in prompts are in Russian. Background work requires a Codex account with an Astra model available in BB.

## Changes since 0.7.0

- Cards preserve relative paths such as `web/app.js` through review and acceptance. Downloading one file saves it as `app.js`. The plugin does not create directories in your project. Use forward slashes and keep paths within 160 characters. Validation errors identify the file by number and explain the problem.
- If a worker uses a forbidden operation, the board records the operation type and discards the report. Other workers can finish. A rejected coordinator decision has no effect. Attempts with no confirmed outcome still require a manual check.

## A worked example

A report counts four orders worth 104. Two rows share an ID. The task asks for a corrected total and a CSV with one row per order.

![The board shows a Sol analyst and an independent Astra reviewer working on the same order report](docs/images/board.png)

The two calculations agree. Order B was counted twice. Removing the extra 23 leaves **81**. Open the completed card to inspect the checks and download `unique_orders.csv`. A follow-up task can use this accepted file.

<details>
<summary>See the completed card, calculations and CSV</summary>

![The accepted CSV contains orders A, B and C worth 17, 23 and 41](docs/images/review.png)

</details>

Both screenshots show the compiled panel replaying a synthetic demo offline. The RPC transport was simulated. The eight-call limit shown belongs to that demo.

## Origins

The starting question was how to give a model the freedom to choose its approach while keeping a project understandable across many runs. [Microsoft FreeHand](https://github.com/microsoft/FreeHand/tree/67a968330f376e5b3791e2778caf27cd908c5781) inspired the design. Its [short system prompt](https://github.com/microsoft/FreeHand/blob/67a968330f376e5b3791e2778caf27cd908c5781/src/freehand/prompt.md) helped shape how we divide responsibility between the model and the program.

* **The model plans.** Astra chooses whether to delegate, which roles and available models to use, what context to pass on and when to revise the plan. A simple task can finish without a team.
* **The plugin keeps the record.** A SQLite queue tracks dependencies, attempts, decisions and artifacts. Each worker gets a task-specific brief. The coordinator can retrieve earlier findings and keep accepted versions for later work.
* **The user sets the boundaries.** The board controls tools, deadlines, parallelism and call limits. Review rules can require separate evidence from a critic before a particular version is accepted.

We built this implementation in TypeScript for BB on Windows. It uses the BB plugin SDK, local Codex CLI processes and BB Memory. It runs without FreeHand or WSL. The [coordinator](engine.ts), [conversation instructions](skills/orchestrator/SKILL.md) and [worker rules](templates/worker/AGENTS.md) show how these ideas became code.

## Installation

> **Already have a plugin called `orchestrator`?** Check its source in BB before installing. The community catalog also uses this ID for [Headquarters](https://github.com/ComicBit/bb-plugin-headquarters). Choose a clean BB profile for this project if the other plugin is installed. If you already use a local copy of this project, keep your existing installation until you have backed up its board data.

Review the source first. BB runs third-party plugins with local privileges. See [BB's Git installation guide](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/distribution.md).

From PowerShell on a Windows machine with BB installed, run

```powershell
bb plugin install https://github.com/kuilef/bb-plugin-orchestrator
```

If the BB command is missing from PATH on a standard Windows install, use

```powershell
& "$HOME\.bb\bin\bb.cmd" plugin install https://github.com/kuilef/bb-plugin-orchestrator
```

Confirm the repository in BB's prompt. The URL follows the default branch. BB builds the plugin from source. You can inspect the board before starting any model work.

### Requirements for running tasks

| Component | What to check |
| --- | --- |
| BB | Tested with BB 0.52.0 and plugin SDK 0.6.255. Use a Codex conversation with a working folder. The planner looks for a model ID such as `gpt-6.3-astra`. If your catalog has no matching Astra model, scheduling cannot start. |
| Codex CLI | Install [Codex](https://github.com/openai/codex) globally via npm and sign in using ChatGPT. Run `codex login status`. The host expects the Windows npm package under `%ProgramFiles%\nodejs` or `%APPDATA%\npm`. API-key login is unsupported. |
| Python | The host expects Python 3.12 at `C:\Python312\python.exe` on a standard system drive. It checks this even for tasks without shell access. |
| Tools | Use pypdf for PDFs and certifi for additional CA certificates. HTML extraction uses Python's HTMLParser. Only the UI test needs Playwright and Chrome. Shell-enabled roles need PowerShell 7 and a working Codex Windows sandbox. |
| BB Memory | Publishing project decisions uses the desktop installation under `%LOCALAPPDATA%\Programs\bb`. Other installation layouts may need changes in [host.ts](host.ts). |

To install the Python packages in the interpreter used by the plugin, run

```powershell
& C:\Python312\python.exe -m pip install playwright pypdf certifi
```

### First run

With the plugin installed and running, type **Включи оркестратор** in a Codex conversation with a workspace. You can include a task in the same message, e.g. **Включи оркестратор и проверь расчёты**. Activation alone creates no card. Enabling the queue can start existing work and consume quota. It keeps the current limits, respects a pause and leaves another conversation's active board alone. The conversation still checks its connection with `status`.

To configure the board before starting, use the panel.

1. Open **Оркестратор** above a Codex conversation. The queue starts off.
2. Open **Настройки** (Settings). Set a finite call budget and review tool permissions before enabling the queue. Zero means no numeric cap. Disable shell and web access if the task does not need them.
3. In **Канбан → Добавить задачу** (Board → Add task), enter a task, expected file and review requirements. For the example above, use `A=17, B=23, B=23, C=41` and ask for the total and CSV by unique ID.
4. Choose **Включить** (Enable) to start scheduling. **Подключить диалог** (Connect conversation) checks the conversation separately. Sending a connection probe uses a model turn.
5. Inspect **Агенты** (Agents) for assignments and tool records. Open the completed card to inspect the accepted version. **Пауза** (Pause) prevents new launches. Stop a task to cancel work already running.

### Parallel cards

Each board defaults to three active cards and six workers across those cards. One Astra coordinator chooses ready work and reviews finished groups while workers run. Each call counts toward the board budget. Only workers occupy worker slots. A card awaiting a user response, a delayed retry or a BB handoff releases its slot. Workspace handoffs run one at a time. Use **Настройки → Ограничения** to adjust the limits. Set cards to 1 for serial scheduling. A saved worker limit of 0 still means unlimited workers. Lower limits apply to new launches and leave running calls alone.

Use **Начать** to mark dependencies, especially for changes to the same files. A dependent card waits for an accepted, current predecessor. Each review uses its own card ID and revision. Resuming a board does not repeat attempts with an uncertain outcome.

## Data, cost and review

* Background jobs, live demos and connection probes consume quota. The board counts launches. One launch can involve multiple provider requests. Set a deadline and a budget before leaving a queue unattended.
* Task text, files and selected context can reach Codex. Board history persists locally. In regular projects accepted decisions can also be written to BB Memory automatically. Shared methods can be visible to other projects. Review exports for drafts and sensitive material before sharing them.
* Project reading and handoff to the original conversation are separate permissions. Shell commands may read files outside the project even when project reading is disabled. Keep shell access off for untrusted tasks.
* An independent review can check a saved version and its evidence. Inspect important outputs yourself. If an attempt was interrupted after a possible external action, check the outcome before retrying.

## Source library and review of revisions

Workers can share public documents across tasks on the same project and host. Personal workspace boards have separate libraries. The library keeps the original bytes, extracted text, URL, retrieval time and SHA-256 in local SQLite storage. Old versions remain on disk after freshness expires. Keep private URLs and credentials out of research tasks.

* `browse` uses a fresh copy by default. Concurrent readers share a download, including requests for different pages of one PDF.
* Use `mode=refresh` for current data. Use `mode=snapshot` with the saved SHA-256 in `version` to read that exact copy offline.
* The **Эффективность** panel breaks down successful reads by downloads, refreshes, cache hits and snapshots. These counts exclude web searches.

For research and science tasks, a critic can confirm individual claims even when the report needs corrections. The next review revisits changed claims, their dependents and claims with expired or superseded evidence. Changes to the method, input data or main conclusion trigger a full review. A critic still reads the complete revision and must approve its exact hash before acceptance.

## Development

Use Node.js 24 and the BB CLI. The locked SQLite test dependency ships prebuilt binaries. Install with lifecycle scripts disabled.

```powershell
npm ci --ignore-scripts
npm run check
npm test
bb plugin build .
```

The standard suite uses simulated model responses. Run `python tests/browse.py` to exercise static document extraction with eight workers. Run `python -I tests/library.py` on Windows to check concurrent reads, expiry, snapshots and isolation with a simulated source. Other offline checks include `node --experimental-strip-types tests/cold.mjs` for process recovery, `node --experimental-strip-types tests/endurance.mjs` for a longer queue, `python tests/connection_ui.py` for the built panel in Chrome and `python tests/tools.py` for local tools on Windows with the standard system-wide Codex installation. The UI test uses simulated BB calls. The recovery test restarts processes and simulates elapsed time.

`tests/autonomy.mjs` and `tests/stage17.mjs` require explicit `--live` and spend real quota. They are excluded from the standard suite.

## License

[MIT](LICENSE) © 2026 kuilef
