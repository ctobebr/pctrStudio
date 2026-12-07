# TODO 与待确认事项

## 1. 同事提供的配置 JSON 文件（待拿到样例后接入）

### 前因后果

本桌面应用（PTCR Studio）的需求来源：手机端（scan Android App）采集点云 + 照片后打包 zip 分享，
后续需要在电脑端对该 zip 数据跑「全景图生成算法」和「自动拼接（HLMRF）算法」两条管线，
处理完成后在桌面程序内渲染点云、查看全景照片。

用户描述的处理输入是：**zip 数据 + 指定的 JSON 文件**。该 JSON 由同事提供，
截至目前（2026-08-26）**尚未拿到样例**，具体结构未知。

### 当前判断

JSON 大概率是一份配置设置文件，可能的方向（按可能性排序）：

1. **算法参数配置**：类似现有 `algorithms/pano-pipeline/ptcrMobile/ptcrPanoStitch/config/*.json`
   （raw/standard/opt 三种模式的全景拼接参数），用于覆盖全景拼接或 HLMRF 的默认参数
2. **数据描述文件**：描述 zip 内批次、照片、点云的对应关系或设备标定信息
3. **混合配置**：既有算法参数又有数据描述

### 现状处理方式

- 第一版**不实现** JSON 解析，管线使用内置默认参数（与手机端默认值完全一致）
- 管线参数集中管理，方便后续接入 JSON 覆盖：
  - 全景管线步骤与命令行：`apps/desktop/electron/services/panoPipeline.cjs` 中的 `buildSteps()`
  - HLMRF 参数：`apps/desktop/electron/services/stitchPipeline.cjs`（默认走 hlmrf-bridge.exe 内置默认值：blockSize=4 / downsample=0.1 / downsampleIcp=0.1 / lumIter=3 / maxConsensusSet=10 / threads=2，可用 CLI 参数覆盖）
- 导入会话时不强制要求 JSON 存在

### 拿到 JSON 样例后的接入步骤（TODO）

- [ ] 确认 JSON 结构：字段名、层级、必填项
- [ ] 在 `panoPipeline.cjs` / `stitchPipeline.cjs` 中增加 JSON 加载逻辑：导入会话时可选附带 JSON，或会话详情页可重新指定
- [ ] JSON 字段 → 管线参数的映射表（全景拼接参数 / HLMRF 参数 / 其他）
- [ ] UI：会话详情页展示当前生效的参数来源（内置默认 / JSON 覆盖），支持查看与修改
- [ ] 校验：JSON 中未知字段的告警提示；参数合法性校验（范围、类型）
- [ ] 若 JSON 属于「数据描述」类：调整会话导入校验逻辑（`apps/desktop/electron/services/sessionStore.cjs`）

## 2. HLMRF 编译（待安装 Visual Studio 生成工具）

- [ ] 安装 [Build Tools for VS2022](https://visualstudio.microsoft.com/downloads/) 或 VS2026，勾选「使用 C++ 的桌面开发」（含 CMake）；VS2026 需额外勾选组件「MSVC v143 - VS 2022 C++ x64/x86 生成工具」（编译脚本已自动适配两种版本，VS2026 时优先选 v143 工具集与依赖库 vc143 一致）
- [ ] 运行 `algorithms/hlmrf-bridge/build-windows.ps1` 编译 `hlmrf-bridge.exe` 并收集运行时 dll 到 `runtime/`
- [ ] 用真实多站位 zip 数据验证拼接结果与手机端一致（global_poses.txt 格式、final_dense_registered_cloud.txt 内容）
- 说明：编译只需一次（或算法更新时）；同事电脑无需安装 VS，直接分发 `runtime/` 目录即可

## 3. 分发打包（后续）

- [ ] electron-builder 打包配置（win nsis / portable），将 `algorithms/` 与 `resources/` 作为 extraResources
- [ ] 打包时确认 Python 方案：依赖同事机器预装 Python（当前方案），或后续改用嵌入式 Python 打包
- [ ] ONNX 模型（1.33GB）不入安装包，保持「放置到 resources\models 或设置中指定路径」的方式

## 4. 算法替换预留（后续可能换更好的拼接/全景算法）

- [ ] 拼接算法替换：新算法封装为 CLI（契约：`--input <dir> --output <dir>`，输出三件套
      `final_dense_registered_cloud.txt` / `preview_sparse_registered_cloud.txt` / `global_poses.txt`），
      替换 `runtime/hlmrf-bridge.exe` 即可，主程序无需改动
- [ ] 全景算法替换：保持「Python 脚本 + 相同步骤名（prepare / stitch / depth / sparse_depth / geom）」契约，
      替换 `algorithms/pano-pipeline/ptcrMobile/` 内脚本即可

## 5. 已知限制

- 点云渲染默认上限 1000 万点（`src/composables/usePointCloudRenderer/config.js`，约 240MB GPU 缓冲），主进程加载超限时均匀采样（与手机端行为一致，上限更高）
- `preview_sparse_registered_cloud.txt` 为预览用降采样点云，渲染优先使用全分辨率合并点云
- 单站位 zip 不触发 HLMRF 拼接（与手机端规则一致），点云查看直接使用该站位原始点云
