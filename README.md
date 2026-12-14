# 🚀 皎月连自动签到

⚠️首先，长期使用强烈建议支持皎月连作者的订阅服务。⚠️

⚠️本项目仅为业余时间所做娱乐项目，本人不承担非本人使用本项目所带来的风险和后果！⚠️

基于 GitHub Actions 的自动化签到脚本，用于 [natpierce.cn](https://www.natpierce.cn/) 网站。读取网站给出的下次可签到时间，到期后自动签到、核实续期并安排下一次唤醒。

## ✨ 功能特性

- 🤖 全自动签到，无需手动操作
- 🔐 账号密码通过 GitHub Secrets 安全存储
- 🧩 自动识别并解决滑块验证码
- 📱 微信推送签到结果（通过 PushPlus）
- ⏰ 自动读取网站返回的“下次可签到时间”，不用本地固定间隔推算
- 🔁 通过 GitHub Environment 等待计时器自动安排下一次唤醒，定时任务作为补跑

## 📋 准备工作

### 1. 获取 PushPlus Token（用于微信推送）

1. 微信搜索并关注公众号「**PushPlus推送加**」
2. 在公众号菜单中找到 Token，复制保存


### 2. Fork 本仓库

点击右上角 **Fork** 按钮，将仓库复制到你自己的账号下

## ⚙️ 配置步骤

### Step 1: 进入 Secrets 设置页面

1. 打开你 Fork 的仓库
2. 点击 **Settings**（设置）
3. 左侧菜单找到 **Secrets and variables** → **Actions**
4. 点击 **New repository secret** 按钮

### Step 2: 添加以下 3 个 Secrets

| 名称 | 值 | 说明 |
|------|-----|------|
| `NATPIERCE_USERNAME` | 你的手机号或邮箱 | 皎月连登录账号 |
| `NATPIERCE_PASSWORD` | 你的密码 |  |
| `PUSHPLUS_TOKEN` | 你的 Token | 从 PushPlus 公众号获取 |

**添加示例：**

```
Name: NATPIERCE_USERNAME
Secret: your_email@example.com

Name: NATPIERCE_PASSWORD  
Secret: YourPassword123.

Name: PUSHPLUS_TOKEN
Secret: abc123def456ghi789
```

### Step 3: 启用自动接力

1. 打开 **Settings → Secrets and variables → Actions → Variables**
2. 添加 Repository variable：`NATPIERCE_TIMER`，值为 `true`
3. 在 **Settings → Actions → General → Workflow permissions** 确认 Actions 可写入仓库内容
4. 在 Actions 中确认两个工作流已启用：**NatPierce Check-in Scheduler** 和 **NatPierce Wake-up**

Wake-up 工作流使用 `natpierce-wait-*` 环境等待计时器。每次运行会重新检查时间，最长等待 22 小时；唤醒后再读最新签到计划。若签到失败，系统会延迟后重试；固定间隔 cron 是补跑保障。GitHub 仍可能延迟工作流，因此无法承诺精确到分钟。

如果只想启用固定间隔补跑、不使用等待计时器，可不设置 `NATPIERCE_TIMER`；到期后会由 cron 发现并签到。

### Step 4: 启用 GitHub Actions

1. 进入仓库的 **Actions** 选项卡
2. 如果看到提示，点击 **I understand my workflows, go ahead and enable them**
3. 确认工作流已启用

## ▶️ 运行方式

### 方式一：手动触发

1. 进入 **Actions** 选项卡，选择 **NatPierce Check-in Scheduler**
2. 点击右侧 **Run workflow**；选 `checkin` 可立即尝试，选 `plan` 可按网站时间检查
3. 等待运行完成，查看摘要和日志中的实际结果

### 方式二：定时自动运行

等待任务到期后会从 GitHub Actions 触发一次计划检查，先读取最新的 `checkin-state.json`，再决定是否登录签到。固定间隔的 cron 工作流也会检查计划，作为等待任务的补跑保障。尚未到网站允许签到时间时不会登录网站。

例如网站返回北京时间 `2026-12-03 18:00:00`，则目标执行时间为北京时间 `2026-12-03 18:05:00`。签到后刷新页面确认服务到期时间已更新，再读取下一次允许时间并保存计划。不会用“上次运行 + 24 小时”推算，也没有额外的 24 小时冷却期。

签到成功后会刷新页面，确认**下次可签到时间和服务到期时间都已更新**，然后自动安排下一轮。页面延迟更新时只重读页面，不会重复提交签到。GitHub 的工作流可能排队延迟，因此不能保证精确到分钟；固定间隔检查可以补跑漏掉的时机。工作流摘要会显示计划目标和实际签到结果。

手动运行时可选择 `status`，只登录读取网站状态、刷新计划，不提交签到。选择 `checkin` 会立即请求网站检查并尝试签到；网站不允许时会明确报告未签到。

选择 `plan` 会按定时任务规则检查计划；没到时间时显示“未登录、未签到”，并跳过依赖安装和网站请求。到期时则会尝试签到并安排下一轮。

对应的定时检查配置为：

```yaml
schedule:
  - cron: '17,47 * * * *'
```

`checkin-state.json` 只保存网站返回的时间和运行状态，不保存账号、密码或登录会话。签到工作流需要仓库内容写入权限；唤醒工作流只需 `actions:write`。并发签到会串行处理，并在执行时读取最新计划。

## 📱 推送效果

签到完成后，你会在微信收到推送通知：

```
皎月连签到：签到成功！
下次可签到时间: 2026-03-17 10:00:00
```

## 🔧 常见问题

### Q: 签到失败怎么办？

1. 检查 Secrets 中的账号密码是否正确
2. 进入 Actions 查看运行日志，了解具体错误
3. 确认皎月连服务未到期

### Q: 没有收到微信推送？

1. 确认已关注「PushPlus推送加」公众号
2. 检查 `PUSHPLUS_TOKEN` 是否正确
3. PushPlus 免费版有每日推送限制

### Q: 如何关闭自动签到？

进入 Actions → Daily NatPierce Check-in → 右侧 **⋯** → **Disable workflow**

或者直接删除仓库

### Q: 账号密码安全吗？

- 账号密码存储在 GitHub Secrets 中
- 代码中不会硬编码任何敏感信息
- 建议定期更换密码

## 📄 项目结构

```
.
├── .github/workflows/
│   ├── daily-checkin.yml   # 计划检查、签到和定时补跑
│   └── checkin-timer.yml   # 等待计时器与下一次唤醒
├── scripts/
│   ├── schedule.js         # 验证网站时间和本地计划
│   └── arm-timer.js        # 按网站时间安排唤醒
├── checkin.js              # 签到主脚本
├── solve_slider.py         # 滑块验证码求解器
├── push_notification.py    # PushPlus 推送脚本
└── README.md
```

## 📜 开源协议

MIT License

---

⭐ 如果这个项目对你有帮助，欢迎 Star！
