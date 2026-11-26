import { ChatMessage } from '../types/platform';

export interface SpaceChannel {
  id: string;
  name: string;
  channelType: 'general' | 'meeting' | 'collab' | 'custom';
  description: string;
  visibility: 'public' | 'private';
  agentIds: string[];
  goalAligned?: boolean;
  alignedSummary?: string;
  unreadCount?: number;
  messages: ChatMessage[];
}

export interface DirectMessageThread {
  id: string;
  agentId: string;
  agentName: string;
  agentTitle: string;
  avatar: string;
  statusDot: 'online' | 'busy' | 'idle';
  subAgents: {
    id: string;
    name: string;
    specialty: string;
    status: '就绪' | '执行中' | '已完成';
  }[];
  subordinateAgentIds: string[];
  messages: ChatMessage[];
}

export interface CreateChannelInput {
  name: string;
  description: string;
  visibility: 'public' | 'private';
  agentIds: string[];
}

export interface CreateChannelValidationResult {
  valid: boolean;
  normalizedName: string;
  error?: string;
}

/**
 * 校验并规范化「创建频道」表单输入
 */
export function validateCreateChannelInput(
  input: CreateChannelInput,
  existingChannelNames: string[]
): CreateChannelValidationResult {
  const raw = input.name.trim().replace(/^#+/, '').trim();
  if (!raw) {
    return {
      valid: false,
      normalizedName: '',
      error: '请输入频道名称（如 设计讨论 / dev）',
    };
  }
  if (raw.length > 32) {
    return {
      valid: false,
      normalizedName: raw,
      error: '频道名称不能超过 32 个字符',
    };
  }
  const duplicate = existingChannelNames.some(
    (n) => n.toLowerCase() === raw.toLowerCase()
  );
  if (duplicate) {
    return {
      valid: false,
      normalizedName: raw,
      error: `频道 #${raw} 已存在，请使用其他名称`,
    };
  }
  return {
    valid: true,
    normalizedName: raw,
  };
}

/**
 * 按关键字过滤可选初始 Agents（支持名称、角色、Codex/助理别名匹配）
 */
export function filterSelectableAgents<
  T extends { id: string; name: string; displayName?: string; description?: string }
>(agents: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return agents;
  return agents.filter(
    (a) =>
      a.name.toLowerCase().includes(q) ||
      (a.displayName && a.displayName.toLowerCase().includes(q)) ||
      (a.description && a.description.toLowerCase().includes(q))
  );
}

/**
 * 构造会议频道对齐目标后流转至协同频道的交接消息
 */
export function buildMeetingHandoffMessage(
  meetingChannelName: string,
  alignedGoalSummary: string,
  timestamp: string
): ChatMessage {
  return {
    id: `handoff-${Date.now()}`,
    senderType: 'agent',
    agentId: 'agent-codex',
    agentName: 'Codex 助理',
    agentRoleIcon: 'architect',
    timestamp,
    reasoningSummary: `已从 #${meetingChannelName} 同步会议共识与目标基线，自动激活多角色并行研发`,
    content: `### 会议目标已对齐 · 启动协同研发执行\n\n- **来源频道**：\`#${meetingChannelName}\`\n- **核心对齐目标**：${alignedGoalSummary}\n- **协同分工**：\n  1. **@系统架构师**：冻结 SSE revision 契约与错误码矩阵\n  2. **@前端研发**：落实单/多角色工作台与频道交互\n  3. **@后端研发**：对接流式增量分发与子代理沙箱执行\n  4. **@测试工程师**：执行端到端回归验证与存证归档`,
  };
}

/**
 * 构造私信中智能体「向下级指派任务」或「调用子代理 (Sub-Agent)」的执行反馈消息
 */
export function buildDelegationReplyMessage(params: {
  leaderName: string;
  leaderId: string;
  mode: 'subordinate' | 'subagent';
  targetNames: string[];
  taskPrompt: string;
  timestamp: string;
}): ChatMessage {
  const { leaderName, leaderId, mode, targetNames, taskPrompt, timestamp } = params;
  const targetsLabel = targetNames.join('、');

  if (mode === 'subagent') {
    return {
      id: `dm-subagent-${Date.now()}`,
      senderType: 'agent',
      agentId: leaderId,
      agentName: leaderName,
      agentRoleIcon: 'architect',
      timestamp,
      reasoningSummary: `正在拉起隔离沙箱子代理 [${targetsLabel}] 并注入项目库上下文`,
      content: `已为您创建并派发 **子代理 (Sub-Agent)** 异步执行该任务：\n\n- **任务指令**：${taskPrompt}\n- **挂载子代理**：\`${targetsLabel}\`\n- **执行策略**：独立 Git Worktree 沙箱并发扫描 → 汇总 AST 与单测结果后回传当前私信窗口。`,
      toolCallTimestamp: timestamp,
      toolCalls: targetNames.map((subName, idx) => ({
        id: `tc-sub-${Date.now()}-${idx}`,
        title: `子代理 ${subName} 正在执行任务切片 #${idx + 1}`,
        toolName: 'Sub-Agent Spawner',
        duration: `${1.2 + idx * 0.6}s`,
        status: 'completed' as const,
        command: `codex subagent spawn --agent "${subName}" --task "${taskPrompt.slice(0, 48)}"`,
        output: `[OK] ${subName} completed analysis and reported 0 blocking errors.`,
      })),
    };
  }

  return {
    id: `dm-delegate-${Date.now()}`,
    senderType: 'agent',
    agentId: leaderId,
    agentName: leaderName,
    agentRoleIcon: 'architect',
    timestamp,
    reasoningSummary: `已将需求拆解为子任务并下发给下级角色：${targetsLabel}`,
    content: `收到指派！我已经完成需求拆解，并向下级智能体 **${targetsLabel}** 分发了执行工单：\n\n- **主任务目标**：${taskPrompt}\n- **下级分工明细**：\n${targetNames
      .map((name, i) => `  ${i + 1}. **@${name}**：负责子模块实现与自测存证输出`)
      .join('\n')}\n- **状态同步**：下级完成后将自动汇总至当前私信及 \`#all\` 频道。`,
    toolCallTimestamp: timestamp,
    toolCalls: [
      {
        id: `tc-del-${Date.now()}`,
        title: `向下级角色 [${targetsLabel}] 派发协同任务单`,
        toolName: 'Task Delegation Bus',
        duration: '0.9s',
        status: 'completed',
        command: `nexus delegate --to "${targetNames.join(',')}" --priority high`,
        output: `Dispatched ${targetNames.length} subordinate tasks to project queue.`,
      },
    ],
  };
}
