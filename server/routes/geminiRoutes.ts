import express from 'express';
import type { GoogleGenAI } from '@google/genai';
import { ApiStatusCode, okResponse, failResponse } from '../../src/shared/apiContracts';

/** real 模式：对话后端未接入，禁止返回任何演示兜底文本 */
export function createUnavailableGeminiRouter(): express.Router {
  const router = express.Router();
  const unavailable = (_req: express.Request, res: express.Response) =>
    res.status(422).json(failResponse(ApiStatusCode.AGENT_UNAVAILABLE, '对话后端未接入'));
  router.post('/api/gemini/chat', unavailable);
  router.post('/api/gemini/generate-workflow', unavailable);
  return router;
}

/** 旧的 Gemini 辅助接口，从迁移前 server.ts 原样搬入；未配置 Key 时返回固定兜底文本（非真实推理） */
export function createGeminiRouter(ai: GoogleGenAI | null): express.Router {
  const router = express.Router();

  router.post('/api/gemini/chat', async (req, res) => {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    const projectName = typeof req.body?.projectName === 'string' ? req.body.projectName.trim() : '客服智能平台';

    if (!prompt) {
      return res.status(400).json(
        failResponse(ApiStatusCode.VALIDATION_FAILED, 'Missing prompt', [
          { field: 'prompt', rule: 'required', message: '提问内容不能为空' },
        ])
      );
    }

    if (!ai) {
      const fallbackReply = `已收到指令并分析完毕：\n\n1. **分支基线**：当前聚焦在 \`${projectName}\` 主干与候选分支，已通过静态依赖校验。\n2. **执行方案**：针对任务「${prompt.slice(0, 42)}」，相关智能体协作链条已就绪，已关联自动化单测套件。\n3. **存证留痕**：本轮执行记录与补丁哈希已写入审计总线，等待后续流转至集成验证节点。`;
      return res.json({
        ...okResponse({ reply: fallbackReply }),
        reply: fallbackReply,
      });
    }

    try {
      const systemInstruction = `你是一个企业级多智能体软件研发工作台（NexusAgent Workbench）的核心智能体协作者。
  当前工程名称：${projectName}。
  请针对用户的研发需求或问题，给出专业、务实且结构清晰的解答。
  语言采用中文，风格专业严谨。`;

      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
        config: {
          systemInstruction,
          temperature: 0.3,
        },
      });

      const replyText = response.text || '';
      res.json({
        ...okResponse({ reply: replyText }),
        reply: replyText,
      });
    } catch (error: any) {
      const fallbackReply = `已收到指令并分析完毕：\n\n1. **分支基线**：当前聚焦在 \`${projectName}\` 分支基线，已通过静态依赖校验。\n2. **执行方案**：针对「${prompt.slice(0, 38)}」，已启用本地容灾推理引擎完成协同分析。`;
      res.json({
        ...okResponse({ reply: fallbackReply }),
        reply: fallbackReply,
      });
    }
  });

  router.post('/api/gemini/generate-workflow', async (req, res) => {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      return res.status(400).json(failResponse(ApiStatusCode.VALIDATION_FAILED, 'Missing prompt'));
    }

    const defaultWf = {
      name: `定制研发流水线: ${prompt.slice(0, 16)}`,
      description: `基于业务需求「${prompt}」自动生成的流水线，覆盖代码检查、自动化测试与审批发布。`,
    };

    if (!ai) {
      return res.json({ ...okResponse({ workflow: defaultWf }), workflow: defaultWf });
    }

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `用户需求: ${prompt}\n请为该软件工程任务生成一个流水线名称和详细描述。请用纯文本返回，第一行是流水线名称，第二行是描述。`,
      });

      const lines = (response.text || '').trim().split('\n').filter(Boolean);
      const workflow = {
        name: lines[0] || defaultWf.name,
        description: lines.slice(1).join(' ') || defaultWf.description,
      };

      res.json({ ...okResponse({ workflow }), workflow });
    } catch {
      res.json({ ...okResponse({ workflow: defaultWf }), workflow: defaultWf });
    }
  });

  return router;
}
