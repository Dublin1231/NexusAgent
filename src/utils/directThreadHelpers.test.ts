import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIRECT_ASSISTANT_NAME,
  inferToolActionType,
  summarizeToolGroup,
  extractReadableFileName,
  formatToolListEntry,
  summarizeFileDiffs,
  groupDirectConversations,
} from './directThreadHelpers';
import { Conversation, FileDiffItem, ProjectItem, ToolCallStep } from '../types/platform';

test('DIRECT_ASSISTANT_NAME exports single source of truth constant', () => {
  assert.equal(DIRECT_ASSISTANT_NAME, 'Codex');
});

test('inferToolActionType classifies command, read, and edit steps accurately', () => {
  assert.equal(inferToolActionType('文件读取', 'cat package.json', '读取 package.json'), 'read');
  assert.equal(inferToolActionType('依赖解析器', 'cat work/fe-chat/package.json', '检查依赖'), 'read');
  assert.equal(inferToolActionType('文件编辑', 'apply_patch src/App.tsx', '更新入口'), 'edit');
  assert.equal(inferToolActionType('Shell 沙箱', 'npm run test', '运行测试套件'), 'command');
});

test('summarizeToolGroup generates combined Chinese action summaries', () => {
  const steps: ToolCallStep[] = [
    {
      id: '1',
      title: '读取 package.json',
      toolName: '文件读取',
      duration: '0.4s',
      status: 'completed',
      command: 'cat package.json',
    },
    {
      id: '2',
      title: '运行单元测试',
      toolName: 'Shell 沙箱',
      duration: '2.1s',
      status: 'completed',
      command: 'npm test',
    },
  ];
  assert.equal(summarizeToolGroup(steps), '已读取文件运行了命令');
  assert.equal(summarizeToolGroup([steps[1]]), '运行了命令');
  assert.equal(summarizeToolGroup([steps[0]]), '已读取文件');
});

test('extractReadableFileName and formatToolListEntry format read, failed, and command entries', () => {
  const readStep: ToolCallStep = {
    id: 'r1',
    title: '检查配置文件',
    toolName: '文件读取',
    duration: '0.2s',
    status: 'completed',
    command: 'cat src/config/release.ts',
  };
  assert.equal(extractReadableFileName(readStep), 'release.ts');
  assert.deepEqual(formatToolListEntry(readStep), {
    kind: 'read',
    fileName: 'release.ts',
    label: '已读取 release.ts',
  });

  const failedStep: ToolCallStep = {
    id: 'f1',
    title: '执行发布检查',
    toolName: 'Shell 沙箱',
    duration: '1.2s',
    status: 'failed',
    command: 'pnpm run check:release',
  };
  assert.equal(formatToolListEntry(failedStep).kind, 'failed');
  assert.equal(formatToolListEntry(failedStep).label, 'Command failed (pnpm run check:release)');
});

test('summarizeFileDiffs totals file count, additions, and deletions', () => {
  const diffs: FileDiffItem[] = [
    { id: 'd1', branch: 'main', filePath: 'a.ts', additions: 12, deletions: 3, lines: [] },
    { id: 'd2', branch: 'main', filePath: 'b.ts', additions: 6, deletions: 1, lines: [] },
  ];
  assert.deepEqual(summarizeFileDiffs(diffs), {
    fileCount: 2,
    additions: 18,
    deletions: 4,
    label: '已编辑 2 个文件',
  });
});

test('groupDirectConversations groups single-mode threads into pinned, project folders, and recent', () => {
  const projects: ProjectItem[] = [
    {
      id: 'p1',
      name: 'Proj A',
      status: '正常运行',
      branch: 'main',
      commit: '111',
      candidateBranch: 'dev',
      candidateCommit: '222',
      updatedAt: '10:00',
      directory: '/workspace/a',
    },
    {
      id: 'p2',
      name: 'Proj B',
      status: '正常运行',
      branch: 'main',
      commit: '333',
      candidateBranch: 'dev',
      candidateCommit: '444',
      updatedAt: '10:00',
      directory: '/workspace/b',
    },
  ];
  const convs: Conversation[] = [
    { id: 'c1', projectId: 'p1', title: 'Pinned A', pinned: true, updatedAt: '10:00', mode: 'single', primaryAgentId: 'a1', messages: [] },
    { id: 'c2', projectId: 'p2', title: 'Recent B', pinned: false, updatedAt: '09:00', mode: 'single', primaryAgentId: 'a1', messages: [] },
    { id: 'c3', projectId: 'p1', title: 'Router Thread', pinned: true, updatedAt: '08:00', mode: 'router', primaryAgentId: 'a1', messages: [] },
  ];

  const grouped = groupDirectConversations(convs, projects, '');
  assert.equal(grouped.pinned.length, 1);
  assert.equal(grouped.recent.length, 1);
  assert.equal(grouped.projectGroups.length, 2);
  assert.equal(grouped.projectGroups[0].threads[0].id, 'c1');
});
