import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateCreateChannelInput,
  filterSelectableAgents,
  buildMeetingHandoffMessage,
  buildDelegationReplyMessage,
} from './spaceHelpers';

test('validateCreateChannelInput validates required name, strips leading #, and prevents duplicates', () => {
  const emptyRes = validateCreateChannelInput(
    { name: '   ', description: '', visibility: 'public', agentIds: [] },
    ['all', '会议频道']
  );
  assert.equal(emptyRes.valid, false);
  assert.ok(emptyRes.error?.includes('请输入频道名称'));

  const dupRes = validateCreateChannelInput(
    { name: '#All', description: '全员频道', visibility: 'public', agentIds: [] },
    ['all', '会议频道']
  );
  assert.equal(dupRes.valid, false);
  assert.ok(dupRes.error?.includes('已存在'));

  const validRes = validateCreateChannelInput(
    { name: '#设计讨论', description: '前端设计相关讨论', visibility: 'private', agentIds: ['agent-fe'] },
    ['all', '会议频道']
  );
  assert.equal(validRes.valid, true);
  assert.equal(validRes.normalizedName, '设计讨论');
});

test('filterSelectableAgents matches name, displayName, and description', () => {
  const agents = [
    { id: 'agent-codex', name: 'Codex', displayName: 'Codex 研发助理', description: '代码库检索与子代理调度' },
    { id: 'agent-assistant', name: '助理', displayName: '私人工程助理', description: '解答疑问与下级任务指派' },
    { id: 'agent-fe', name: '前端研发', displayName: '前端架构与UI', description: 'React与交互组件' },
  ];

  assert.equal(filterSelectableAgents(agents, '').length, 3);
  assert.equal(filterSelectableAgents(agents, 'codex').length, 1);
  assert.equal(filterSelectableAgents(agents, '子代理').length, 1);
  assert.equal(filterSelectableAgents(agents, '前端').length, 1);
});

test('buildMeetingHandoffMessage produces structured handoff summary for #协同研发', () => {
  const msg = buildMeetingHandoffMessage('会议频道', '确定单角色与多角色分离及 #all 频道规范', '14:35');
  assert.equal(msg.senderType, 'agent');
  assert.ok(msg.content.includes('#会议频道'));
  assert.ok(msg.content.includes('确定单角色与多角色分离及 #all 频道规范'));
});

test('buildDelegationReplyMessage supports both subordinate task delegation and sub-agent spawning', () => {
  const subMsg = buildDelegationReplyMessage({
    leaderName: '助理',
    leaderId: 'agent-assistant',
    mode: 'subordinate',
    targetNames: ['前端研发', '后端研发'],
    taskPrompt: '优化会话栏与项目库选择器',
    timestamp: '14:40',
  });
  assert.ok(subMsg.content.includes('@前端研发'));
  assert.ok(subMsg.content.includes('@后端研发'));
  assert.equal(subMsg.toolCalls?.length, 1);

  const subAgentMsg = buildDelegationReplyMessage({
    leaderName: 'Codex',
    leaderId: 'agent-codex',
    mode: 'subagent',
    targetNames: ['SubAgent-AST-Scanner', 'SubAgent-Test-Runner'],
    taskPrompt: '扫描全仓并运行单元测试',
    timestamp: '14:42',
  });
  assert.ok(subAgentMsg.content.includes('子代理 (Sub-Agent)'));
  assert.equal(subAgentMsg.toolCalls?.length, 2);
});
