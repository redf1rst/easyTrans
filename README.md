# 轻译 · easyTrans

轻量级沉浸式翻译浏览器扩展（Chrome 111+ / Manifest V3），当前版本 `v1.7.2`。

零构建、零第三方依赖、无账号与遥测。直接加载扩展目录即可使用，所有翻译请求由浏览器直连你自己配置的模型接口。

![双语对照效果](docs/images/bilingual-page.png)

## 主要功能

- **网页双语对照**：沉浸式多种译文样式（纯净、下划线、高亮、模糊等），自动跳过代码块并优先翻译视口内段落。
- **视频字幕翻译**：支持 YouTube、Bilibili 等常见视频站点，提供双语字幕下载。
- **划词翻译**：选中文本弹出翻译卡片，支持按键、图标或自动触发。
- **自定义API**：自定义管理AI供应商
- **提示词与术语表**：可切换翻译风格、追加自定义指令、维护固定术语对照。
- **支持 WebDAV 备份**

## 界面预览

| 快捷弹窗 | 供应商管理 |
| :---: | :---: |
| <img src="docs/images/popup.png" alt="快捷弹窗" width="280" /> | <img src="docs/images/options-providers.png" alt="供应商管理" width="540" /> |

**WebDAV 备份**

![WebDAV 备份](docs/images/options-backup.png)

## 安装

1. 下载本仓库代码，或在 Releases 中下载打包好的 zip 并解压。
2. 打开 `chrome://extensions`，启用右上角的 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择项目根目录（包含 `manifest.json` 的目录）。
4. 打开扩展设置页，在 **供应商** 中填写 API Key（Ollama / LM Studio 等本地地址无需填写）并选择模型即可开始使用。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Alt + A` | 翻译 / 还原当前页面 |
| `Alt + Q` | 翻译当前选中的文字 |
| `Alt + S` | 开启 / 关闭视频字幕翻译 |

可在 `chrome://extensions/shortcuts` 中自行修改。

## 隐私说明

- 扩展不包含任何统计、上报或中转服务，翻译请求从浏览器直接发往你配置的接口地址。
- API Key、设置、术语表与错误日志仅保存在本机 `chrome.storage.local` 中。
- 启用 WebDAV 备份时，WebDAV 账号密码仅保存在本机，不会写入远端备份文件；备份中是否包含模型 API Key 可在备份页自行开关。

## 开发与打包

项目无构建步骤，修改 `src/` 后在 `chrome://extensions` 点击刷新即可生效。`src/dev/` 仅用于本地预览与测试，打包发布时会自动排除。

```bash
# 运行单元与集成测试（浏览器测试会自动查找 Chromium，也可通过 QY_CHROME 指定路径）
npm test

# 运行完整扩展端到端测试
npm run test:e2e

# 生成干净的发布压缩包（默认输出到上级目录，可用 --out 指定目录）
python scripts/build.py
```

## 目录结构

```text
.
├── manifest.json          # MV3 扩展清单
├── icons/                 # 扩展图标
├── src/
│   ├── background/        # Service Worker、供应商请求、WebDAV 客户端
│   ├── content/           # 页面解析、双语渲染、划词、字幕、悬浮球
│   ├── common/            # 常量、存储、提示词与公共工具
│   ├── options/           # 设置页
│   ├── popup/             # 工具栏弹窗
│   ├── styles/            # 共享样式与主题变量
│   └── dev/               # 本地开发预览桥与测试页面（不进发布包）
├── scripts/build.py       # 发布打包脚本
├── tests/                 # 单元测试与端到端测试
└── docs/images/           # README 截图
```
