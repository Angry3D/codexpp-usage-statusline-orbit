# 用量状态栏 Orbit

在 Codex 输入框旁，随时看清这次回复等了多久、用了多少 Token、离上下文压缩还有多远。

- **请求耗时**：实时看首字等待和总耗时，回看最近 10 次请求。
- **输出速度**：对比单次请求和本轮对话的速度，查看变化曲线。
- **Token 用量**：按最近请求、本轮对话或整个会话查看用量和缓存命中率。
- **上下文**：液位表示已用空间，虚线标出压缩点。可为当前会话的模型调整窗口大小，或设置提前压缩。

![上下文面板示例：已用 82%，接近 320K 压缩点](assets/orbit.jpg)

## 安装和显示

在 Codex++ 社区搜索「用量状态栏 Orbit」，安装并启用即可，无需另开服务。**请先停用「用量状态栏 Pro」**，避免重复显示或触发两次压缩。

统计在本机完成。只有展开「供应商」时，Orbit 才会使用本机配置的凭据向该供应商查询余额和倍率。

[使用指南：手动安装、读数说明与压缩设置](https://github.com/Angry3D/codexpp-usage-statusline-orbit/blob/master/GUIDE.md)

## 开源许可与署名

基于 [@130040167](https://github.com/130040167) 的 [用量状态栏 Pro v0.3.1](https://github.com/130040167/codexpp-usage-statusline-remix/tree/v0.3.1) 优化，独立维护。试管组件源自 [Obsidian Prism](https://github.com/RMvdesi/obsidian-prism) · [@RMvdesi](https://github.com/RMvdesi)。

[主体](LICENSE)与[试管](vendor/prism/LICENSE)依据 AGPLv3 和 GPLv3 各自的第 13 条组合分发。可在「设置 → 第三方开源声明」查看 [Prism 声明](vendor/prism/NOTICE)、[第三方许可](vendor/prism/THIRD_PARTY_NOTICES.md)和[图标署名](assets/lucide-LICENSE.txt)。
