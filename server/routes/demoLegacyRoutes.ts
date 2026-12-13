import express from 'express';
import {
  ApiStatusCode,
  okResponse,
  failResponse,
  validateSendMessageReq,
} from '../../src/shared/apiContracts';
import type { DemoStore } from '../services/demoStore';

/**
 * demo 模式专用的旧接口，代码从迁移前的 server.ts 原样搬入，行为不变。
 * 这些接口只回显或写内存，不落库；real 模式不挂载（M2/M3 由真实领域路由替换）。
 */
export function createDemoLegacyRouter(store: DemoStore): express.Router {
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

    const { conversationId, content, modelName, mode } = validation.value;
    const aiReplyText = `已收到指令并完成工程快照分析：\n\n1. **分支基线**：当前聚焦在 \`main @ a1b2c3d\`，已通过静态类型检查与依赖树核验。\n2. **执行方案**：针对「${content.slice(0, 42)}」，已协调对应智能体生成实现补丁并绑定自动化单元测试。\n3. **存证留痕**：本次变更的 SHA-256 指纹已实时写入审计链，可随时在右侧面板核验。`;

    res.json(
      okResponse({
        conversationId,
        mode,
        modelName,
        reply: aiReplyText,
      })
    );
  });

  router.patch('/api/v1/notifications/read-all', (_req, res) => {
    store.notifications = store.notifications.map((n) => ({ ...n, unread: false }));
    res.json(okResponse({ unreadCount: 0 }));
  });

  return router;
}
