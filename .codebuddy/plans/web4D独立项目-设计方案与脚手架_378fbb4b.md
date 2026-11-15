---
name: web4D独立项目-设计方案与脚手架
overview: 在 D:\HBuilderProjects\web4D 新建完全独立的 Web4D 项目，落地「软件定义虚拟采集棚」理念：用 AI 生成式多视角/自由视角视频替代物理相机阵列，产出可拖拽操控的 4D 影像。技术路线双线分期（一期免训练直出 4D 视频闭环，二期 4DGS 训练增强），算力采用编排层优先 + Mock 推理适配（GPU 环境后置）。本轮交付=完整设计方案文档 + 可运行的项目骨架（FastAPI 后端 + React/TS 前端 + docker-compose）。
design:
  architecture:
    framework: react
    component: tdesign
  styleKeywords:
    - Glassmorphism
    - 暗色科技
    - 霓虹发光
    - 玻璃磨砂
    - 3D 虚拟摄影棚
    - 微动效
  fontSystem:
    fontFamily: Poppins
    heading:
      size: 30px
      weight: 600
    subheading:
      size: 18px
      weight: 500
    body:
      size: 14px
      weight: 400
  colorSystem:
    primary:
      - "#22D3EE"
      - "#3B82F6"
      - "#8B5CF6"
    background:
      - "#0A0E17"
      - "#111827"
      - "#1A2235"
    text:
      - "#E5E7EB"
      - "#94A3B8"
    functional:
      - "#22C55E"
      - "#EF4444"
      - "#F59E0B"
todos:
  - id: design-doc
    content: 编写 Web4D 完整技术方案文档 docs/技术方案-v1.0.md
    status: completed
  - id: backend-scaffold
    content: 用 [skill:web3d-fastapi-arch] 初始化 FastAPI 后端骨架与分层
    status: completed
    dependencies:
      - design-doc
  - id: mock-inference
    content: 实现推理适配层与 .4dv 容器封装（Mock 合成视频）
    status: completed
    dependencies:
      - backend-scaffold
  - id: frontend-scaffold
    content: 用 [skill:web3d-frontend-react] 搭建 React+Vite+AntD 前端骨架与路由布局
    status: completed
    dependencies:
      - design-doc
  - id: studio-page
    content: 实现虚拟采集棚 3D 可视化（环形相机阵+轨迹编辑）
    status: completed
    dependencies:
      - frontend-scaffold
  - id: pipeline-player
    content: 实现管线任务流看板与 4D 播放器（时间轴+视角拖拽）
    status: completed
    dependencies:
      - frontend-scaffold
      - mock-inference
  - id: docker-compose
    content: 配置 docker-compose 与镜像源并一键启动验证闭环
    status: completed
    dependencies:
      - backend-scaffold
      - frontend-scaffold
---

{"todolist":[{"id":"design-doc","content":"编写 Web4D 完整技术方案文档 docs/技术方案-v1.0.md","status":"completed"},{"id":"backend-scaffold","content":"用 [skill:web3d-fastapi-arch] 初始化 FastAPI 后端骨架与分层","status":"pending"},{"id":"mock-inference","content":"实现推理适配层与 .4dv 容器封装（Mock 合成视频）","status":"pending"},{"id":"frontend-scaffold","content":"用 [skill:web3d-frontend-react] 搭建 React+Vite+AntD 前端骨架与路由布局","status":"pending"},{"id":"studio-page","content":"实现虚拟采集棚 3D 可视化（环形相机阵+轨迹编辑）","status":"pending"},{"id":"pipeline-player","content":"实现管线任务流看板与 4D 播放器（时间轴+视角拖拽）","status":"pending"},{"id":"docker-compose","content":"配置 docker-compose 与镜像源并一键启动验证闭环","status":"pending"}]}