import { ProcessManager } from '../../process/processManager';

const dataDir = process.env.NEXUS_TEST_DATA_DIR!;
const procguardPath = process.env.NEXUS_TEST_PROCGUARD!;
const pidLog = process.env.NEXUS_TEST_PID_LOG!;
const fakeAgent = process.env.NEXUS_TEST_FAKE_AGENT!;

const manager = new ProcessManager({ dataDir, procguardPath });
const agent = await manager.spawnAgent({
  runId: 'run_backend_host',
  command: process.execPath,
  args: [fakeAgent, '--pid-log', pidLog, '--tree', '--hold'],
  cwd: process.cwd(),
});

process.stdout.write(
  `${JSON.stringify({ hostPid: process.pid, pid: agent.pid, guardPid: agent.guardPid })}\n`
);

setInterval(() => {}, 1000);
