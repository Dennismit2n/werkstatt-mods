import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

// Nachstellung vom 30.11.2026 (Sitzung c50e8558, Lauf wf_8dae34f7-cad):
// Workflow-Agenten stehen nie in $.agent.list(). Stirbt einer am 5-Stunden-Limit
// oder an der Abo-Meldung, kommt kein SubagentStop, nur sein Rundenende
// (turn.complete mit reason "error"). Danach zählt die Bremse ihn weiter.

const T0 = Date.parse('2026-11-30T13:40:05Z')
const MIN = 60 * 1000

function engine(on: Parameters<TestBody>[1]) {
  const clock = mock.clock(on, { now: T0 })
  on('command.register', () => ({ value: { command: 'agentenbremse' } }))
  on('ui.toast', () => ({ value: undefined }))
  // Workflow-Agenten listet die Engine nicht.
  on('agent.list', () => ({ value: [] }))
  let spawned = 0
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: `w${(spawned += 1)}` }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('classic.SubagentStop', () => ({}) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return clock
}

type SpawnArgs = Parameters<Parameters<TestBody>[0]['agent']['spawn']>[0]
const workflowSpawn = (description: string, agentIndex: number) =>
  ({
    prompt: 'p',
    description,
    subagentType: 'workflow-subagent',
    workflow: { runId: 'wf_8dae34f7-cad', agentIndex },
  }) as unknown as SpawnArgs

// So endet ein Agent, der am Limit stirbt: Rundenende mit Fehler, kein SubagentStop.
async function dieAtLimit($: Parameters<TestBody>[0], agentId: string) {
  await $.turn.complete({
    turnId: `t-${agentId}`,
    agentId,
    answer: "You've hit your 5-hour limit",
    durationMs: 1000,
    isAborted: false,
    reason: 'error',
  } as never)
}

test('Lauf 5 nachgestellt: zwei Agenten sterben am Limit, der Neustart 31 Minuten später darf starten', async ($, on) => {
  const clock = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  // 13:40:05 beheben:befunde startet, 13:43:22 stirbt er am Limit.
  const first = await $.agent.spawn(workflowSpawn('beheben:befunde', 1))
  expect(first.deny).toBeUndefined()
  await clock.advance(3 * MIN + 17_000)
  await dieAtLimit($, 'w1')

  // 13:43:22 pruefen:browser startet und stirbt sofort.
  const second = await $.agent.spawn(workflowSpawn('pruefen:browser', 2))
  expect(second.deny).toBeUndefined()
  await dieAtLimit($, 'w2')

  // 14:11:09 Neustart desselben Laufs: Es läuft nichts mehr, also frei.
  await clock.advance(28 * MIN)
  const restart = await $.agent.spawn(workflowSpawn('beheben:befunde', 1))
  expect(restart.deny).toBeUndefined()
})

test('Gegenprobe: ein sauber beendeter Workflow-Agent (SubagentStop) gibt den Platz frei', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.agent.spawn(workflowSpawn('eins', 1))
  await $.agent.spawn(workflowSpawn('zwei', 2))
  expect((await $.agent.spawn(workflowSpawn('drei', 3))).deny).toContain('Agenten-Bremse')

  await $.classic.SubagentStop({
    agent_id: 'w1',
    agent_type: 'workflow-subagent',
    stop_hook_active: false,
    agent_transcript_path: '',
  } as never)
  expect((await $.agent.spawn(workflowSpawn('drei', 3))).deny).toBeUndefined()
})

test('Selbstheilung: Tote zählen nur bis eine Stunde nach ihrem Start', async ($, on) => {
  const clock = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.agent.spawn(workflowSpawn('eins', 1))
  await $.agent.spawn(workflowSpawn('zwei', 2))
  // Beide sterben ohne jedes Ende-Signal (schlimmster Fall).

  await clock.advance(59 * MIN)
  expect((await $.agent.spawn(workflowSpawn('drei', 3))).deny).toContain('laufen schon 2 Agenten')

  await clock.advance(2 * MIN)
  expect((await $.agent.spawn(workflowSpawn('drei', 3))).deny).toBeUndefined()
})
