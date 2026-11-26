import express from 'express';
import type { GoogleGenAI } from '@google/genai';
import {
  ApiStatusCode,
  okResponse,
  failResponse,
  validateSendMessageReq,
  validateCreateTaskReq,
  validateVerifyEvidenceReq,
  validateApprovalDecisionReq,
  validateCreateAgentReq,
} from '../../src/shared/apiContracts';
import type { DemoStore } from '../services/demoStore';

/**
 * demo 模式专用的旧接口，代码从迁移前的 server.ts 原样搬入，行为不变。
 * 这些接口只回显或写内存，不落库；real 模式不挂载（M2/M3 由真实领域路由替换）。
 */
export function createDemoLegacyRouter(store: DemoStore, ai: GoogleGenAI | null = null): express.Router {
  const router = express.Router();

  router.post('/api/v1/conversations/:id/messages', async (req, res) => {
    const validation = validateSendMessageReq({
      ...req.body,
      conversationId: req.params.id,
    });
    if (!validation.ok) {
      return res
        .status(422)
        .json(failResponse(ApiStatusCode.VALIDATION_FAILED, '消息参数校验未通过', validation.errors));
    }

    const { conversationId, content, modelName, mode, projectName } = validation.value;
    let aiReplyText = '';

    if (ai) {
      try {
        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: content,
          config: {
            systemInstruction: `你是企业级多智能体软件研发工作台（NexusAgent Workbench）的核心智能体协作者。当前工程：${projectName}。请用专业、简洁的中文给出结构化工程解答。`,
            temperature: 0.3,
          },
        });
        aiReplyText = response.text || '';
      } catch {
        aiReplyText = '';
      }
    }

    if (!aiReplyText) {
      aiReplyText = `已收到指令并完成工程快照分析：\n\n1. **分支基线**：当前聚焦在 \`main @ a1b2c3d\`，已通过静态类型检查与依赖树核验。\n2. **执行方案**：针对「${content.slice(0, 42)}」，已协调对应智能体生成实现补丁并绑定自动化单元测试。\n3. **存证留痕**：本次变更的 SHA-256 指纹已实时写入审计链，可随时在右侧面板核验。`;
    }

    res.json(
      okResponse({
        conversationId,
        mode,
        modelName,
        reply: aiReplyText,
      })
    );
  });

  router.post('/api/v1/tasks', (req, res) => {
    const validation = validateCreateTaskReq(req.body || {});
    if (!validation.ok) {
      return res
        .status(422)
        .json(failResponse(ApiStatusCode.VALIDATION_FAILED, '任务参数校验未通过', validation.errors));
    }
    const { title, ownerId, branch, dependencies } = validation.value;
    const newTask = {
      id: `task-${Date.now()}`,
      number: `${store.tasks.length + 1}.`,
      title,
      description: `由工作台指派生成: ${title}`,
      status: '进行中' as const,
      ownerId,
      ownerName: 'Codex',
      upstreamName: '代码合并 (4.)',
      branch,
      startedAt: '刚刚',
      duration: '预计 30m',
      progress: 0,
      fileCount: 1,
      primaryFile: '执行计划.md',
      additions: 12,
      deletions: 0,
      latestCommitMsg: '自动创建子研发任务节点',
      latestCommitHash: '99c1d2e',
      latestCommitTime: '刚刚',
      nextStep: '分发代码实现',
      notes: title,
      dependencies,
    };
    store.tasks.push(newTask);
    res.json(okResponse(newTask));
  });

  router.patch('/api/v1/evidence/:fileId/verify', (req, res) => {
    const validation = validateVerifyEvidenceReq({
      ...req.body,
      fileId: req.params.fileId,
    });
    if (!validation.ok) {
      return res
        .status(422)
        .json(failResponse(ApiStatusCode.VALIDATION_FAILED, '存证核验参数不合法', validation.errors));
    }
    const { fileId, status, note } = validation.value;
    res.json(okResponse({ fileId, status, note, verifiedAt: '刚刚' }));
  });

  router.post('/api/v1/runs/:runId/steer', (req, res) => {
    const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction.trim() : '';
    if (!instruction) {
      return res.status(422).json(
        failResponse(ApiStatusCode.VALIDATION_FAILED, '引导指令不能为空', [
          { field: 'instruction', rule: 'required', message: '请输入有效的沙箱引导指令' },
        ])
      );
    }
    res.json(
      okResponse({
        runId: req.params.runId,
        stepId: `rs-${Date.now()}`,
        instruction,
        status: 'completed',
      })
    );
  });

  router.post('/api/v1/agents', (req, res) => {
    const validation = validateCreateAgentReq(req.body || {});
    if (!validation.ok) {
      return res
        .status(422)
        .json(failResponse(ApiStatusCode.VALIDATION_FAILED, '智能体创建参数校验失败', validation.errors));
    }
    res.json(okResponse({ id: `agent-${Date.now()}`, ...validation.value, status: '就绪' }));
  });

  router.post('/api/v1/approvals/:approvalId/decision', (req, res) => {
    const validation = validateApprovalDecisionReq({
      ...req.body,
      approvalId: req.params.approvalId,
    });
    if (!validation.ok) {
      return res
        .status(422)
        .json(failResponse(ApiStatusCode.VALIDATION_FAILED, '审批参数校验未通过', validation.errors));
    }
    res.json(okResponse(validation.value));
  });

  router.patch('/api/v1/notifications/read-all', (_req, res) => {
    store.notifications = store.notifications.map((n) => ({ ...n, unread: false }));
    res.json(okResponse({ unreadCount: 0 }));
  });

  return router;
}
