import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

/**
 * VR 全景漫游引擎（纯 three.js，不依赖 Vue 响应式）
 *
 * 架构约定：
 * - Vue 只负责 UI 壳，通过 callbacks 接收渲染层状态
 * - 全景渲染 = 单盒贴眼跟随 + ShaderMaterial 双 cubemap 透视补偿混合
 *   （复刻参考站单 mesh 架构，CDP 实测 uniforms：progress/pano0Map/pano1Map/panoXPosition）
 * - 站点间移动 = 参考站同款"真移动 + 全景混合"：
 *   锚点 = 固定 5 个地面虚线环（分别位于各 sweep 站位处，与展示板一一对应），
 *   点击锚点 = 相机沿直线走到该站位，全程视线冻结（构图不变，直勾勾走过去）；
 *   眼位插值产生光流（两侧后退、锚点迎面），双全景按同一曲线混合，
 *   盒面深度处两画面逐像素重合（无重影），落定当前槽原子换装目标全景（无缝接管），
 *   全程保持模型为隐形遮挡体（不现形 GLB 实景）
 * - explore 双坐标：站立 sweep 时模型为隐形遮挡体（全景为主画面）；
 *   转换/移动中同样保持模型隐形（参考站混合画面 = 纯全景）
 * - explore 锚点强制贴地（统一地面 FLOOR_Y）；点击拾取只对一张不可见地面碰撞平面
 *   做射线检测（忽略墙/天花板/全景盒），命中后就近匹配锚点
 * - 沙盘 = 真实重建 glb（GLTFLoader 异步加载）+ 站点圆盘，dollhouse/floorplan 共用；
 *   explore 模式下同一模型作为隐形遮挡体（墙体剔除墙后锚点）
 *
 * 三种模式（对齐 jimumeta 的 Explore / DollHouse / FloorPlan）：
 * - explore   第一人称全景漫游（六面盒全景 + 热点步行切换）
 * - dollhouse 沙盘俯瞰（真实模型 orbit 交互 + 点击站点进入）
 * - floorplan 正射俯视（正射相机 + 平移缩放 + DOM 标注层点击进入）
 * - 模式间切换 = 黑屏遮罩 + 相机重定位（对应 Tour.TransitionType.fade_to_black）
 */

// 全景盒半边长 8m：盒全程贴眼跟随（眼居盒心，画面与盒尺寸无关）。
// 片元按"锚点透视补偿"从照片原点取采样方向，盒面深度处的画面与真实世界
// 逐像素对齐：静态时眼位 = 照片原点，等价旧 2D 贴图盒；
// 过渡期两槽采样射线恒交于盒面片元点 → 盒面深度处两画面重合，无重影
const BOX_HALF = 8
// 全景盒朝向基准角：与参考站逐位对齐的权威约定。
// 定标方法（CDP 运行时取证）：参考站 sweepList 每个站点的运行时四元数
// 恒等于 q_conv(initialYaw) ⊗ Ry(90°)，即盒 yaw = 90° − initialYaw
// （s0-s4 实测 83.68/82.74/85.55/90.00/88.51°，与公式逐位吻合），
// E1/E2 同位姿截图实验证实该约定下画面内容与参考站对齐，锚点环落位一致。
// 朝向不旋转盒（盒 rotation.y 恒 0），而以 panoRot uniform 注入 shader（见 _panoRotVec）
const PHOTO_BASE_YAW = THREE.MathUtils.degToRad(90)
const BASE_FOV = 75
const MIN_FOV = 30
const MAX_FOV = 100
const FADE_MS = 900         // 黑屏遮罩过渡时长（模式切换/进入站点）
const MOVE_MS = 1500        // 锚点切换交叉淡化时长（参考站 CDP 实测固定 ≈1.5s，与步距无关）
const FLOOR_Y = -1.476      // 全场景统一地面高度（5 个 sweep 地面高差 <1.3cm，取均值）
const TAP_HIT_RADIUS = 0.5  // 地面命中点匹配锚点的半径（米）

const DOLLHOUSE_FOV = 50
const ORBIT_PITCH_MIN = THREE.MathUtils.degToRad(20)
const ORBIT_PITCH_MAX = THREE.MathUtils.degToRad(85)
const ORBIT_DIST_MIN = 5
const ORBIT_DIST_MAX = 60

const PLAN_CAM_HEIGHT = 60  // 正射相机高度（米）
const PLAN_ZOOM_MIN = 0.5
const PLAN_ZOOM_MAX = 5

const CUBE_CACHE_SIZE = 3         // cubemap 组缓存容量（LRU），每组 6 张 2048² 贴图
const SITE_COLOR = 0x35e0c8       // 站点圆盘常态色
const SITE_ACTIVE_COLOR = 0x8dff72// 当前站点高亮色
const SITE_DISK_RADIUS = 0.25     // 站点圆盘半径（米）
const SITE_LIFT = 0.02            // 圆盘抬离地面的间距，避免与地面 z-fighting
const MARKER_SIZE = 0.6           // explore 锚点地面圆盘直径（米；真实展厅站间距 ~8m、亮白地板，加大保证醒目）
const MARKER_LIFT = 0.02          // 锚点环抬离地面的间距，避免与地面 z-fighting
const MARKER_DIM_OPACITY = 0.3    // 已访问锚点的暗淡透明度（参考站 CDP 实测 IDLE_OPACITY）
const MARKER_FADE_MS = 300        // 锚点明暗渐变时长（参考站 CDP 实测 ≈300ms 线性渐变）
const LABEL_OFFSET = 0.55         // 文字标签中心偏离锚点的距离（米，摆在锚点朝当前站位一侧）
const LABEL_HEIGHT = 0.16         // 文字标签世界高度（米），宽度按画布比例换算
const LABEL_CANVAS_W = 560        // 标签画布宽（px），容纳 6 个展区汉字
const LABEL_CANVAS_H = 160        // 标签画布高（px）
const LABEL_FONT_PX = 80          // 标签文字字号（px）

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

/**
 * 简易补间：数值从 from 到 to，rAF 驱动
 * 返回取消函数
 */
function tween({ from, to, duration, easing = easeInOutCubic, onUpdate, onComplete }) {
  const start = performance.now()
  let rafId = 0
  let cancelled = false
  function tick(now) {
    if (cancelled) return
    const t = Math.min((now - start) / duration, 1)
    const value = from + (to - from) * easing(t)
    onUpdate(value)
    if (t < 1) {
      rafId = requestAnimationFrame(tick)
    } else {
      onComplete?.()
    }
  }
  rafId = requestAnimationFrame(tick)
  return () => {
    cancelled = true
    cancelAnimationFrame(rafId)
  }
}

export default class PanoramaViewer {
  /**
   * @param {HTMLElement} container 挂载容器
   * @param {Object} callbacks
   *   - onPlanUpdate(list)      floorplan 模式每帧回调：站点标注屏幕坐标与朝向
   *   - onLoadingChange({visible, text}) 加载状态变化
   *   - onSceneChange(sceneId)  当前场景变化
   *   - onModeChange(mode)      模式变化（explore | dollhouse | floorplan）
   *   - onFade(opacity)         模式切换黑屏遮罩透明度 0~1
   *   - onZoomHud(text)         缩放 HUD 文本（放大倍率）
   * @param {Object} opts
   *   - markerRingUrl 锚点环贴图 URL（缺省用 canvas 程序化虚线环兜底）
   *   - panoMode 全景朝向模式：'photo'（缺省，cubemap 按照片系存储，demo 数据）
   *     | 'world'（cubemap 按世界系存储，真实 tour.json 数据）
   *   - floorY 统一地面高度（米，缺省 FLOOR_Y；真实数据 marker 落在 y=0）
   */
  constructor(container, callbacks = {}, opts = {}) {
    this.container = container
    this.callbacks = callbacks
    // 世界系模式：cubemap 文件按世界朝向存储（GL 标准采样），无需逐场景旋转补偿
    this.panoMode = opts.panoMode === 'world' ? 'world' : 'photo'
    this.floorY = Number.isFinite(opts.floorY) ? opts.floorY : FLOOR_Y

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 1, 1100)
    this.orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200) // floorplan 用
    this.renderer = new THREE.WebGLRenderer({ antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    container.appendChild(this.renderer.domElement)

    // 全景盒：单盒贴眼跟随 + shader 双 cubemap 透视补偿混合（复刻参考站单 mesh 架构）。
    // 不内翻几何：BackSide 渲染内表面；transparent/depthTest=false 复刻旧旗标
    // （explore 模式下隐形沙盘写的深度不能剔除全景像素）
    this.panoGeometry = new THREE.BoxGeometry(BOX_HALF * 2, BOX_HALF * 2, BOX_HALF * 2)
    this.panoUniforms = {
      pano0Map: { value: null },
      pano1Map: { value: null },
      pano0Position: { value: new THREE.Vector3() }, // 照片拍摄原点（世界坐标）
      pano1Position: { value: new THREE.Vector3() },
      pano0Rot: { value: new THREE.Vector2(1, 0) },  // (cosφ, sinφ)，φ = PHOTO_BASE_YAW − initialYaw
      pano1Rot: { value: new THREE.Vector2(1, 0) },
      uMirrorX: { value: this.panoMode === 'world' ? 0 : 1 }, // 照片系 x 反射开关：1=反射（demo）0=关闭（世界系）
      progress: { value: 0 }, // 0=全景0 1=全景1（与眼位插值同曲线）
    }
    this.panoMaterial = new THREE.ShaderMaterial({
      uniforms: this.panoUniforms,
      vertexShader: /* glsl */ `
        varying vec3 vWorldPosition;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPosition = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform samplerCube pano0Map;
        uniform samplerCube pano1Map;
        uniform vec3 pano0Position;
        uniform vec3 pano1Position;
        uniform vec2 pano0Rot;
        uniform vec2 pano1Rot;
        uniform float uMirrorX;
        uniform float progress;
        varying vec3 vWorldPosition;
        // 锚点透视补偿采样：以照片原点为视点对盒面片元取方向，
        // 再从世界系旋回照片系（盒 yaw=φ 等价于照片系方向 = Ry(−φ)·世界方向）。
        // 采样前对照片系方向施加 x 轴反射：旧管线内翻盒（geometry.scale(-1,1,1)）
        // 把 px 面翻到几何系 −x 方向且视图内不镜像，CubeTexture 标准采样无此反射，
        // 反射方向恰好复刻该手性约定（dp.x<0 → 反射后 +x → px 面，与旧管线一致）
        vec3 samplePano(samplerCube cubemap, vec3 anchorPos, vec2 rot, vec3 surface) {
          vec3 d = normalize(surface - anchorPos);
          float c = rot.x;
          float s = rot.y;
          vec3 dp = vec3(c * d.x - s * d.z, d.y, s * d.x + c * d.z);
          // uMirrorX=1：施加 x 反射（复刻旧内翻盒手性，demo 照片系数据）；
          // uMirrorX=0：直接采样（世界系 cubemap，GL 标准朝向，真实数据）
          vec3 dir = mix(dp, vec3(-dp.x, dp.y, dp.z), uMirrorX);
          return textureCube(cubemap, dir).rgb;
        }
        void main() {
          vec3 c0 = samplePano(pano0Map, pano0Position, pano0Rot, vWorldPosition);
          vec3 c1 = samplePano(pano1Map, pano1Position, pano1Rot, vWorldPosition);
          gl_FragColor = vec4(mix(c0, c1, progress), 1.0);
          #include <colorspace_fragment>
        }
      `,
      side: THREE.BackSide,
      transparent: true,
      depthTest: false,
    })
    this.panoBox = new THREE.Mesh(this.panoGeometry, this.panoMaterial)
    // 透明队列按"盒中心=相机位置(距离0)"排序会把全景盒排到最后绘制，
    // 覆盖掉先画的锚点环（锚点 depthWrite=false 留不下深度）——盒必须最先画
    this.panoBox.renderOrder = -1
    this.scene.add(this.panoBox)

    // 沙盘组：真实重建 glb + 站点圆盘（dollhouse/floorplan 共用）
    this.modelGroup = new THREE.Group()
    this.modelGroup.visible = false
    this.scene.add(this.modelGroup)
    this.siteDiskGeometry = new THREE.CircleGeometry(SITE_DISK_RADIUS, 36)
    this.siteDiskGeometry.rotateX(-Math.PI / 2) // 平躺朝天
    this.siteDisks = new Map() // sceneId -> { mesh, material }
    this._modelPromise = null
    this._modelReady = false
    this._hasModel = false // registerScenes 时按 modelUrl 置位（无沙盘数据为 false）

    // explore 锚点：地面虚线环 mesh 组（摆在相邻 sweep 真实位置，点击即步行过去）
    this.hotspotGroup = new THREE.Group()
    this.hotspotGroup.visible = false
    this.scene.add(this.hotspotGroup)
    this.hotspotGeometry = new THREE.PlaneGeometry(MARKER_SIZE, MARKER_SIZE)
    this.hotspotGeometry.rotateX(-Math.PI / 2) // 平躺朝天
    this.hotspotMaterial = new THREE.MeshBasicMaterial({
      map: this._createRingTexture(), // canvas 环兜底，参考站原贴图加载后替换
      color: 0xff3b30, // 红色染色：白色环贴图 × 红 = 红环（真实展厅是亮白反光地板，白环不可辨）
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.visitedScenes = new Set()   // 到过的站位 id：已访问锚点暗淡（悬停恢复高亮）
    this.hoveredHotspotId = null     // 当前悬停锚点的场景 id（明暗渐变由每帧逻辑驱动）
    // 参考站锚点原贴图（白色同心圆环，CDP 从参考站 markerTexture 取证导出）；
    // Electron 下贴图路径由外部传入（localfile:// URL），不传时保持 canvas 兜底环
    if (opts.markerRingUrl) {
      new THREE.TextureLoader().load(opts.markerRingUrl, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace
        // 禁用 mipmap：环带是细笔画 + 透明底，8m 外掠射角下画面深度缩小，
        // mip 平均会把环带 alpha 摊薄到趋零（锚点整环不可见，CDP 实测定位）
        tex.generateMipmaps = false
        tex.minFilter = THREE.LinearFilter
        this.hotspotMaterial.map = tex
        this.hotspotMaterial.needsUpdate = true
        // 贴图异步到达时锚点可能已按兜底环建好：同步换装所有已建锚点的独立材质
        for (const mesh of this.hotspotGroup.children) {
          mesh.material.map = tex
          mesh.material.needsUpdate = true
        }
      })
    }

    // 户型俯视底图平面（floorplan.png 按标定系数铺在 y=0 地面，仅户型视角渲染；
    // 无 glb 沙盘时户型模式以此图为底，站点圆盘与 DOM 标注叠在其上）
    this.planGroup = new THREE.Group()
    this.planGroup.visible = false
    this.scene.add(this.planGroup)
    this._planImageSpec = null

    // 锚点文字标签：平铺在锚点旁的地面标牌（场景名），共用一块几何体，贴图/材质按场景名缓存
    this.labelGeometry = new THREE.PlaneGeometry(
      LABEL_HEIGHT * (LABEL_CANVAS_W / LABEL_CANVAS_H), LABEL_HEIGHT
    ).rotateX(-Math.PI / 2) // 平躺朝天
    this._labelTextures = new Map()  // 场景名 -> 文字贴图
    this._labelMaterials = new Map() // 场景名 -> 标签材质

    // 地面碰撞平面：锚点拾取的唯一射线靶（约束：忽略墙面/天花板/全景盒）。
    // colorWrite/depthWrite 双关 = 渲染上完全不可见，但射线检测仍可命中；
    // 高度随当前场景地面（_rebuildHotspotMarkers 内对齐 floorY）
    this.groundPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), // 平躺朝天
      new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })
    )
    this.groundPlane.renderOrder = -2 // 最先"画"（实际不输出任何像素）
    this.scene.add(this.groundPlane)

    // 视角状态（explore）
    this.lon = 0
    this.lat = 0
    this.fov = BASE_FOV

    // 第一人称连续位置（世界坐标）：锚点可落在 sweep 连线中间点，
    // 不再局限于 sweep 站位；_onSweep 标记是否站在 sweep 上（决定全景/模型渲染）
    this._pos = new THREE.Vector3()
    this._onSweep = true

    // 模式状态
    this.mode = 'explore'
    this.flying = false // 模式切换锁

    // 沙盘 orbit 状态（中心/距离待模型加载后由包围盒推导）
    this.orbit = { yaw: 0.6, pitch: THREE.MathUtils.degToRad(62), dist: 16, center: new THREE.Vector3() }
    this._orbitBaseDist = 16 // HUD 倍率基准

    // 户型正射状态
    this.planPan = new THREE.Vector2(0, 0) // 视野中心（世界 x/z）
    this.planFitHalf = 8                   // 初始视野半高（米），模型加载后按包围盒更新
    this.planZoom = 1

    // 业务数据
    this.sceneMap = new Map() // id -> 场景数据
    this.connections = {}
    this.currentSceneId = null

    // cubemap 组缓存（LRU）：sceneId -> { promise, cube, lastUsed }
    this.cubeCache = new Map()
    this._cubeClock = 0
    this._activeCubeIds = new Set() // 正在被显示/过渡使用的 cubemap，不参与淘汰

    // 运行时状态
    this.switching = false
    this.running = true
    this._loadingVisible = false
    this._cancelWalk = null
    this._flyMoving = false // sweep 飞行中标志（渲染循环不再分支，仅作运行时状态暴露）
    this._fadeValue = 0
    this._raycaster = new THREE.Raycaster()

    this._bindEvents()
    this._resize()
    this._loop()

    // 调试接口：浏览器控制台可直接读取相机与锚点状态
    window.__viewer = this
  }

  /* ==================== 对外 API ==================== */

  /**
   * 注册场景数据（真实 sweep 数据）：
   * - sceneList：{ id, name, position, marker, initialYaw, cubemap[6] }
   * - connections：{ sceneId: [相邻 sceneId] }
   * - modelUrl：沙盘 glb（异步后台加载，进度走 LoadingMask）
   */
  registerScenes(sceneList, connections, modelUrl, planImage) {
    this.sceneMap.clear()
    sceneList.forEach((s) => this.sceneMap.set(s.id, { ...s }))
    this.connections = connections
    // 无沙盘模型的真实数据：步行过渡跳过"模型就绪"前置（没有隐形遮挡体也能漫游）
    this._hasModel = Boolean(modelUrl)

    this._buildSiteDisks(sceneList)
    if (modelUrl) this._loadModelAsync(modelUrl)
    else this._fitViewsToMarkers(sceneList) // 无模型：按站点包围盒拟合俯瞰/正射视野
    if (planImage && planImage.url && planImage.calib) this._loadPlanImage(planImage)
  }

  /** 进入初始场景（首屏加载，无转向动画） */
  async enter(sceneId) {
    const target = this.sceneMap.get(sceneId)
    if (!target) return
    this._showLoading(true, '正在加载全景…')
    let cube
    try {
      cube = await this._loadCube(target)
    } catch (e) {
      this._showLoading(true, '全景加载失败，请刷新页面重试')
      return
    }
    this._setPano0(target, cube)
    this._pos.set(target.position[0], target.position[1], target.position[2])
    this.lon = target.landingLon != null ? target.landingLon : 0 // 初始视角对齐落定基准朝向
    this.lat = 0
    this._onSweep = true
    this.currentSceneId = sceneId
    this.visitedScenes.add(sceneId) // 出发地同样算"到过"：锚点按已访问暗淡显示
    this._activeCubeIds.add(sceneId)
    this._applyModelState()
    this._rebuildHotspotMarkers()
    this._refreshSiteHighlight()
    this.callbacks.onSceneChange?.(sceneId)
    this._showLoading(false)
  }

  /**
   * 切换到 sweep 站位（兼容入口）：等价于飞到该 sweep 的地面位置
   */
  async switchTo(sceneId) {
    const s = this.sceneMap.get(sceneId)
    if (!s) return
    await this.moveTo(
      new THREE.Vector3(s.position[0], s.position[1], s.position[2]),
      sceneId,
      true,
    )
  }

  /**
   * 锚点切换过渡（explore 模式内，对齐参考站，CDP 取证机制）：
   *
   * sweep 站位间 = 真移动 + 全景混合：眼位沿 A→B 缓动平移产生光流（两侧场景
   * 后退、锚点场景迎面放大），双全景在 shader 内按 progress 混合（与眼位插值
   * 同曲线）。混合是"锚点透视补偿"式的：两槽各自以目标/出发照片原点为视点采样，
   * 射线恒交于盒面片元点 → 盒面深度处画面逐像素重合，无重影、无后退感；
   * 落定 pano0 原子换装目标全景并归零 progress（末帧画面逐像素一致，无缝接管）
   * - 视线姿态全程冻结（lon/lat 均不动）——落定视角 = 点击前视角，俯仰角原样保留
   * - 非 sweep 目标（路径中间点兜底路径，现网所有锚点均 isSweep=true）：
   *   眼位落定传送、无过渡动画，仅更新站位，模型恢复真实渲染，锚点按新位置重建
   * - FOV 全程不变、无黑屏、无旋转；时长固定 ≈1.5s 与步距无关
   *
   * @param {THREE.Vector3} point 目标地面点（世界坐标）
   * @param {string} targetId 目标相邻 sweep id（用于全景换装与站点状态）
   * @param {boolean} isSweepPoint 目标是否为 sweep 站位（决定落定渲染形态）
   */
  async moveTo(point, targetId, isSweepPoint) {
    if (this.mode !== 'explore') return
    if (this.switching || !this.sceneMap.has(targetId)) return
    // 模型未就绪时无法完成过渡（后台加载中，稍后可点）；无沙盘模型的数据不设此前置
    if (this._hasModel && !this._modelReady) return
    this.switching = true

    const fromId = this.currentSceneId
    // 到过即已访问：出发地标记暗淡（参考站实测出发地 puck 同样变 0.3）；
    // 点击后指针未动不会触发 pointermove，须主动清除悬停态
    if (fromId) this.visitedScenes.add(fromId)
    this.hoveredHotspotId = null

    const targetScene = this.sceneMap.get(targetId)

    // 非 sweep 中间点兜底路径：眼位原地传送、无过渡动画（维持原行为）
    if (!isSweepPoint) {
      this._loadCube(targetScene).catch(() => {})
      this.visitedScenes.add(targetId) // 中间点同样会走到：一并标记已访问
      this._pos.copy(point)
      this._onSweep = false
      this.switching = false
      this._applyModelState()
      this._rebuildHotspotMarkers()
      this._refreshSiteHighlight()
      this.callbacks.onSceneChange?.(this.currentSceneId)
      return
    }

    // ---- sweep 站位飞行（参考站同款"真移动 + 全景混合"）----

    // 目标全景预载（落定接管必需，等待加载完成）
    let targetCube
    try {
      targetCube = await this._loadCube(targetScene)
    } catch (e) {
      this.switching = false
      return
    }
    this._activeCubeIds.add(targetId)
    this.visitedScenes.add(targetId) // 预载成功才标记目标已访问：失败原地返回时不变暗

    // 目标全景装入混合槽 pano1：照片原点 = 目标站位（真实照片拍摄点，非 marker 点），
    // 过渡期眼位向照片原点走近，透视补偿让目标画面同步从"远处望"过渡到"身临其境"
    const u = this.panoUniforms
    u.pano1Map.value = targetCube
    u.pano1Position.value.set(targetScene.position[0], targetScene.position[1], targetScene.position[2])
    u.pano1Rot.value.copy(this._panoRotVec(targetScene))
    u.progress.value = 0

    // 参考站同款：转换全程保持模型为隐形遮挡体（画面 = 全景混合，不现形 3D 模型）。
    this._setModelGhostMode(true)
    this._flyMoving = true

    const startLon = this.lon
    const startLat = this.lat
    const startPos = this._pos.clone()
    const duration = MOVE_MS

    // 单一 tween：视线姿态全程冻结；眼位 A→B 缓动产生光流，全景混合 progress
    // 与眼位同曲线（S 形中点对齐：眼走到一半时混合也到一半）
    await new Promise((resolve) => {
      this._cancelWalk = tween({
        from: 0,
        to: 1,
        duration,
        easing: (t) => t,
        onUpdate: (tau) => {
          this.lon = startLon
          this.lat = startLat
          const k = THREE.MathUtils.smoothstep(tau, 0, 1)
          this._pos.lerpVectors(startPos, point, k)
          u.progress.value = k
        },
        onComplete: resolve,
      })
    })

    // 落定（sweep 末帧眼位已到 point，此处幂等兜底）：pano0 原子换装目标全景并归零
    // progress——末帧 progress=1 画面（纯目标全景）与换装后 progress=0 画面逐像素一致，
    // 无缝接管；JS 单线程保证换装与归零同帧完成，帧间无中间态
    this._pos.copy(point)
    this._flyMoving = false
    this._onSweep = true
    this._setPano0(targetScene, targetCube)
    if (fromId && fromId !== targetId) this._activeCubeIds.delete(fromId)
    this.currentSceneId = targetId
    // 落定保持点击前视角（lon/lat 原样保留，参考站实测落定不转头、俯仰角沿用）
    this.switching = false
    this._applyModelState()
    this._rebuildHotspotMarkers()
    this._refreshSiteHighlight()
    this.callbacks.onSceneChange?.(this.currentSceneId)
  }

  /**
   * 从沙盘/户型模式进入某个站点：黑屏 → 换装全景 → 相机归位球心 → 淡入
   */
  async enterSite(sceneId) {
    if (this.flying || !this.sceneMap.has(sceneId)) return
    if (this.mode === 'explore') {
      this.switchTo(sceneId)
      return
    }
    if (sceneId === this.currentSceneId) {
      this.setMode('explore')
      return
    }

    this.flying = true
    const fromId = this.currentSceneId
    const target = this.sceneMap.get(sceneId)
    await this._fadeVeil(1)

    let cube
    try {
      cube = await this._loadCube(target)
    } catch (e) {
      await this._fadeVeil(0)
      this.flying = false
      return
    }

    this._activeCubeIds.add(sceneId)
    this._setPano0(target, cube)
    this._activeCubeIds.delete(fromId)
    this.currentSceneId = sceneId
    this.visitedScenes.add(sceneId) // 沙盘点入的站点同样标记已访问
    this._pos.set(target.position[0], target.position[1], target.position[2])
    this._onSweep = true
    this._rebuildHotspotMarkers()

    // 切回 explore 状态
    this.camera.fov = this.fov
    this.camera.updateProjectionMatrix()
    this.panoBox.visible = true
    this.mode = 'explore'
    this._applyModelState()
    this._refreshSiteHighlight()
    this.callbacks.onSceneChange?.(sceneId)
    this.callbacks.onModeChange?.('explore')

    await this._fadeVeil(0)
    this.flying = false
  }

  /** 黑屏遮罩过渡（1=全黑 0=透明）：时长 FADE_MS，easeInOut 缓动 */
  _fadeVeil(target) {
    const from = this._fadeValue
    const start = performance.now()
    return new Promise((resolve) => {
      const step = (now) => {
        if (!this.running) {
          resolve()
          return
        }
        const t = Math.min((now - start) / FADE_MS, 1)
        const k = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
        this._fadeValue = from + (target - from) * k
        this.callbacks.onFade?.(this._fadeValue)
        if (t < 1) requestAnimationFrame(step)
        else resolve()
      }
      requestAnimationFrame(step)
    })
  }

  /**
   * 模式切换：黑屏遮罩 → 相机/显隐重定位 → 淡入
   * 进入沙盘/户型前确保真实模型已就绪（未就绪则显示加载进度）
   * @param {'explore'|'dollhouse'|'floorplan'} mode
   */
  async setMode(mode) {
    if (!['explore', 'dollhouse', 'floorplan'].includes(mode)) return
    if (mode === this.mode || this.flying || this.switching) return
    if (mode !== 'explore' && !this.currentSceneId) return

    this.flying = true
    if (mode !== 'explore' && this._hasModel) {
      // 仅真实 glb 沙盘需要等待加载；无模型（户型底图模式）直接进入
      const ok = await this._ensureModel()
      if (!ok) {
        this.flying = false
        return
      }
    }
    await this._fadeVeil(1)

    if (mode === 'explore') {
      // 回到第一人称：相机归位盒心，恢复用户上次 FOV
      this.camera.fov = this.fov
      this.camera.updateProjectionMatrix()
      this.panoBox.visible = true
      this.hotspotGroup.visible = true
    } else {
      this.panoBox.visible = false
      this.hotspotGroup.visible = false
      if (mode === 'dollhouse') this.camera.fov = DOLLHOUSE_FOV
    }

    this.mode = mode
    this._applyModelState()
    this.callbacks.onModeChange?.(mode)
    await this._fadeVeil(0)
    this.flying = false
  }

  /** 重置视角到当前场景的初始朝向 */
  resetView() {
    if (this.mode !== 'explore') return
    const scene = this.sceneMap.get(this.currentSceneId)
    if (!scene) return
    this.lon = scene.landingLon != null ? scene.landingLon : 0
    this.lat = 0
    this.fov = BASE_FOV
    this.camera.fov = this.fov
    this.camera.updateProjectionMatrix()
  }

  /** 释放所有资源（组件卸载时必须调用） */
  dispose() {
    this.running = false
    this._cancelWalk?.()
    this.cubeCache.forEach((entry) => entry.cube?.dispose())
    this.cubeCache.clear()
    this._disposeObject(this.modelGroup)
    this._disposeObject(this.planGroup)
    this.panoGeometry.dispose()
    this.siteDiskGeometry.dispose()
    this.hotspotGeometry.dispose()
    for (const mesh of this.hotspotGroup.children) mesh.material.dispose() // 逐锚点独立材质
    this.hotspotMaterial.map.dispose()
    this.hotspotMaterial.dispose()
    this.labelGeometry.dispose()
    this._labelTextures.forEach((t) => t.dispose())
    this._labelMaterials.forEach((m) => m.dispose())
    this.groundPlane.geometry.dispose()
    this.groundPlane.material.dispose()
    this.panoMaterial.dispose()
    this.renderer.dispose()
    this._removeEvents()
    this.renderer.domElement.remove()
  }

  /* ==================== 内部实现 ==================== */

  /**
   * 场景采样旋转量 (cosφ, sinφ)（shader 内作用 = Ry(−φ)·世界方向）：
   * - photo 模式：盒 yaw = φ = 90° − initialYaw（见 PHOTO_BASE_YAW 注释）
   * - world 模式：cubemap 按世界系存储，立方体框架 = 世界系绕 Y 转 180°
   *   （px↔世界−X、pz↔世界−Z），需 Ry(π) 把世界方向转到框架系，固定 φ=π → (−1, 0)
   */
  _panoRotVec(scene) {
    if (this.panoMode === 'world') return new THREE.Vector2(-1, 0)
    const phi = PHOTO_BASE_YAW - (scene.initialYaw || 0)
    return new THREE.Vector2(Math.cos(phi), Math.sin(phi))
  }

  /** 装载当前全景槽（pano0）：贴图、照片原点与朝向，progress 归零 */
  _setPano0(scene, cube) {
    const u = this.panoUniforms
    u.pano0Map.value = cube
    u.pano1Map.value = cube // samplerCube 槽必须绑定有效纹理（progress=0 不采样 pano1）
    u.pano0Position.value.set(scene.position[0], scene.position[1], scene.position[2])
    u.pano0Rot.value.copy(this._panoRotVec(scene))
    u.progress.value = 0
  }

  /** 加载遮罩统一入口（记录可见性，供后台任务判断是否刷新文本） */
  _showLoading(visible, text) {
    this._loadingVisible = visible
    this.callbacks.onLoadingChange?.({ visible, text })
  }

  /** 后台模型加载进度：仅在遮罩可见时刷新文本，避免打扰已进入的全景 */
  _reportModelProgress(text) {
    if (this._loadingVisible) this._showLoading(true, text)
  }

  /** 异步加载真实沙盘 glb，成功后按包围盒更新 orbit/正射参数 */
  _loadModelAsync(modelUrl) {
    this._modelPromise = new Promise((resolve, reject) => {
      new GLTFLoader().load(
        modelUrl,
        (gltf) => resolve(gltf.scene),
        (e) => {
          if (e.total) {
            const pct = Math.round((e.loaded / e.total) * 100)
            this._reportModelProgress(`正在加载沙盘模型 ${pct}%`)
          }
        },
        reject
      )
    })
    this._modelPromise
      .then((modelRoot) => {
        // 贴图质量增强：各向异性过滤拉满 + 颜色空间修正（消除 explore 飞行中
        // 模型现形画面的马赛克/发灰，对齐参考站的清晰实景渲染）
        const maxAniso = this.renderer.capabilities.getMaxAnisotropy()
        modelRoot.traverse((obj) => {
          if (!obj.isMesh) return
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
          mats.forEach((m) => {
            for (const key of ['map', 'emissiveMap']) {
              const tex = m[key]
              if (tex) {
                tex.anisotropy = maxAniso
                tex.colorSpace = THREE.SRGBColorSpace
                tex.needsUpdate = true
              }
            }
            for (const key of ['normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) {
              const tex = m[key]
              if (tex) {
                tex.anisotropy = maxAniso
                tex.needsUpdate = true
              }
            }
          })
        })
        this.modelGroup.add(modelRoot)
        this._fitViewsToModel()
        this._modelReady = true
        this._applyModelState() // explore 模式下立即启用墙体遮挡
        this._rebuildHotspotMarkers() // 模型加载完成后重建锚点（锚点位置固定，不依赖模型）
      })
      .catch(() => {
        this._modelPromise = null
      })
  }

  /** 确保 glb 就绪（供进入沙盘/户型前等待），返回是否可用 */
  async _ensureModel() {
    if (this._modelReady) return true
    if (!this._modelPromise) return false
    this._showLoading(true, '正在加载沙盘模型…')
    try {
      await this._modelPromise
      return true
    } catch (e) {
      this._showLoading(true, '沙盘模型加载失败')
      return false
    } finally {
      if (this._modelReady) this._showLoading(false)
    }
  }

  /**
   * explore 模式的墙体遮挡：把沙盘模型变成"隐形遮挡体"。
   * explore 画面 = 全景照片盒（墙只是像素），本身挡不住任何东西，
   * 隔壁房间的锚点环会直接"印"在墙面上。让模型只写深度不输出颜色后，
   * 锚点环经深度测试被真实墙体裁掉——只有门洞等真正可见方向才显示环（对齐原站）。
   */
  _setModelGhostMode(on) {
    this.modelGroup.traverse((obj) => {
      if (!obj.isMesh) return
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
      mats.forEach((m) => {
        if (!m.userData._origSurface) {
          m.userData._origSurface = {
            colorWrite: m.colorWrite,
            transparent: m.transparent,
            depthWrite: m.depthWrite,
          }
        }
        if (on) {
          m.colorWrite = false // 不画颜色：画面保持全景照片
          m.transparent = false // 强制进不透明队列，先于锚点环写深度
          m.depthWrite = true
        } else {
          Object.assign(m, m.userData._origSurface) // 沙盘/户型恢复真实外观
        }
      })
    })
  }

  /** 按当前模式应用沙盘状态：explore 模型常驻真实世界坐标（站位=隐形遮挡体，飞行/中间点=真实渲染）；沙盘/户型=真实渲染 */
  _applyModelState() {
    // 户型底图只在户型视角出现（explore 第一人称画面/沙盘俯瞰不渲染它）
    this.planGroup.visible = this.mode === 'floorplan' && Boolean(this._planImageSpec)
    if (this.mode === 'explore') {
      if (!this._modelReady) {
        this.modelGroup.visible = false // 模型未就绪：暂无遮挡（后台加载，就绪后自动启用）
        return
      }
      this.modelGroup.visible = true
      this.modelGroup.position.set(0, 0, 0) // explore 世界 = 真实世界坐标（相机位于 _pos）
      this._setModelGhostMode(this._onSweep) // 站在 sweep：隐形遮挡体（画面=全景）；飞行/中间点：真实渲染
      this._setSiteDisksVisible(false) // 站点圆盘只属于沙盘/户型视角，第一人称画面不出现
    } else {
      this.modelGroup.visible = true
      this.modelGroup.position.set(0, 0, 0)
      this._setModelGhostMode(false)
      this._setSiteDisksVisible(true)
    }
  }

  /** 模型就绪后：orbit 中心/距离、正射视野半高全部由真实包围盒推导 */
  _fitViewsToModel() {
    const box = new THREE.Box3().setFromObject(this.modelGroup)
    box.getCenter(this.orbit.center)
    this.planPan.set(this.orbit.center.x, this.orbit.center.z)
    const size = box.getSize(new THREE.Vector3())
    const radius = Math.max(size.x, size.z)
    this.orbit.dist = THREE.MathUtils.clamp(radius * 1.6, 10, 40)
    this._orbitBaseDist = this.orbit.dist
    this.planFitHalf = THREE.MathUtils.clamp(radius * 0.62, 5, 25)
  }

  /** 无沙盘模型：按站点 marker 包围盒拟合 orbit 中心/距离与正射视野半高（户型底图大于站点范围，已含余量） */
  _fitViewsToMarkers(sceneList) {
    const xs = sceneList.map((s) => s.marker[0])
    const zs = sceneList.map((s) => s.marker[2])
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2
    const cz = (Math.min(...zs) + Math.max(...zs)) / 2
    const radius = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 2
    this.orbit.center.set(cx, 0, cz)
    this.planPan.set(cx, cz)
    this.orbit.dist = THREE.MathUtils.clamp(radius * 1.8, 10, 40)
    this._orbitBaseDist = this.orbit.dist
    this.planFitHalf = THREE.MathUtils.clamp(radius * 0.8, 5, 25)
  }

  /**
   * 户型底图：floorplan.png 按标定系数（像素→世界 XZ 仿射）铺成 y=0 地面平面。
   * 引擎按纹理实际尺寸反算图像四角世界坐标；仅户型视角可见（_applyModelState 控制）
   */
  _loadPlanImage(spec) {
    this._planImageSpec = spec
    new THREE.TextureLoader().load(spec.url, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace
      tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy() // 缩放观察时细线保持清晰
      const { a11, a12, bx, a21, a22, bz } = spec.calib
      const w = tex.image.width
      const h = tex.image.height
      // 图像左列/顶行/底行的世界坐标（v=0 为图像顶行）
      const xLeft = bx
      const xRight = a11 * w + a12 * 0 + bx
      const zTop = a21 * 0 + a22 * 0 + bz
      const zBottom = a21 * 0 + a22 * h + bz
      // PlaneGeometry.rotateX(-90°) 后顶边落在 z 较小一侧：图像顶行 z 较大时翻转纹理 V 方向
      tex.flipY = zTop < zBottom
      const geometry = new THREE.PlaneGeometry(
        Math.abs(xRight - xLeft), Math.abs(zBottom - zTop)
      ).rotateX(-Math.PI / 2)
      const material = new THREE.MeshBasicMaterial({ map: tex })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.set((xLeft + xRight) / 2, 0, (zTop + zBottom) / 2)
      mesh.renderOrder = -1 // 底图最先绘制，站点圆盘/DOM 标注叠加其上
      this.planGroup.add(mesh)
    })
  }

  /** 用 sweep marker 坐标建站点圆盘（点击进入 + 当前站点高亮） */
  _buildSiteDisks(sceneList) {
    for (const [sceneId, rec] of this.siteDisks) {
      this.modelGroup.remove(rec.mesh)
      rec.material.dispose()
    }
    this.siteDisks.clear()

    sceneList.forEach((s) => {
      const material = new THREE.MeshBasicMaterial({
        color: SITE_COLOR,
        transparent: true,
        opacity: 0.85,
      })
      const mesh = new THREE.Mesh(this.siteDiskGeometry, material)
      mesh.position.set(s.marker[0], s.marker[1] + SITE_LIFT, s.marker[2])
      mesh.userData.sceneId = s.id
      this.modelGroup.add(mesh)
      this.siteDisks.set(s.id, { mesh, material })
    })
  }

  /** 沙盘/户型上高亮当前站点 */
  _refreshSiteHighlight() {
    for (const [sceneId, rec] of this.siteDisks) {
      const active = sceneId === this.currentSceneId
      rec.material.color.setHex(active ? SITE_ACTIVE_COLOR : SITE_COLOR)
      rec.mesh.scale.setScalar(active ? 1.3 : 1)
    }
  }

  /** 站点圆盘显隐（步行过渡期间暂隐，避免第一人称画面里出现沙盘标记） */
  _setSiteDisksVisible(visible) {
    for (const rec of this.siteDisks.values()) rec.mesh.visible = visible
  }

  /** 加载单面全景原图（2048² jpg），返回 HTMLImageElement 供 CubeTexture 组装 */
  _loadFaceImage(url) {
    return new Promise((resolve, reject) => {
      new THREE.ImageLoader().load(url, resolve, undefined, reject)
    })
  }

  /**
   * 加载一个场景的六面 cubemap（LRU 缓存，容量 CUBE_CACHE_SIZE 组）
   * 正在被显示的组（_activeCubeIds）不会被淘汰
   */
  _loadCube(scene) {
    const id = scene.id
    const hit = this.cubeCache.get(id)
    if (hit) {
      hit.lastUsed = ++this._cubeClock
      return hit.promise
    }
    const promise = Promise.all(scene.cubemap.map((url) => this._loadFaceImage(url))).then((images) => {
      // CubeTexture 面序 px,nx,py,ny,pz,nz 与 scenes.cubemap 数组序一致；
      // sRGB 硬件解码为线性（shader 内 colorspace_fragment 回 sRGB 输出）
      const cube = new THREE.CubeTexture(images)
      cube.colorSpace = THREE.SRGBColorSpace
      cube.anisotropy = this.renderer.capabilities.getMaxAnisotropy()
      cube.needsUpdate = true
      return cube
    })
    const entry = { promise, cube: null, lastUsed: ++this._cubeClock }
    this.cubeCache.set(id, entry)
    promise.then((cube) => {
      entry.cube = cube
      this._evictCubeCache()
    })
    promise.catch(() => this.cubeCache.delete(id))
    return promise
  }

  /** 超出容量的最久未使用组：释放贴图并移出缓存 */
  _evictCubeCache() {
    const evictable = [...this.cubeCache.entries()]
      .filter(([id, entry]) => entry.cube && !this._activeCubeIds.has(id))
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed)
    while (this.cubeCache.size > CUBE_CACHE_SIZE && evictable.length) {
      const [id, entry] = evictable.shift()
      if (!this.cubeCache.has(id) || this._activeCubeIds.has(id)) continue
      this.cubeCache.delete(id)
      entry.cube.dispose()
    }
  }

  /** 生成地面虚线环贴图（深色描边 + 白色虚线圆环 + 中心圆点，任意背景下都醒目） */
  _createRingTexture() {
    const size = 256
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    // 深色描边层：先画加粗的深色虚线，压住亮背景（屏幕/白墙），保证环在复杂画面上依然可辨
    ctx.lineCap = 'round'
    ctx.setLineDash([26, 15])
    ctx.strokeStyle = 'rgba(20, 24, 30, 0.55)'
    ctx.lineWidth = 19
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, 100, 0, Math.PI * 2)
    ctx.stroke()
    // 白色虚线圆环（叠加在描边层之上）
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)'
    ctx.lineWidth = 11
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, 100, 0, Math.PI * 2)
    ctx.stroke()
    // 中心圆点：深色描边 + 白色实心
    ctx.setLineDash([])
    ctx.strokeStyle = 'rgba(20, 24, 30, 0.55)'
    ctx.lineWidth = 12
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, 24, 0, Math.PI * 2)
    ctx.stroke()
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)'
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, 24, 0, Math.PI * 2)
    ctx.fill()
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.generateMipmaps = false // 同 IMG 贴图分支：mip 摊薄环带 alpha 导致远处不可见
    tex.minFilter = THREE.LinearFilter
    return tex
  }

  /**
   * 生成锚点文字标签贴图（canvas 程序化绘制）：
   * 半透明深色圆角底板 + 白色场景名，保证任意地面亮度下可读
   */
  _createLabelTexture(name) {
    if (this._labelTextures.has(name)) return this._labelTextures.get(name)
    const canvas = document.createElement('canvas')
    canvas.width = LABEL_CANVAS_W
    canvas.height = LABEL_CANVAS_H
    const ctx = canvas.getContext('2d')
    // 圆角底板
    ctx.fillStyle = 'rgba(13, 17, 23, 0.66)'
    ctx.beginPath()
    ctx.roundRect(6, 6, LABEL_CANVAS_W - 12, LABEL_CANVAS_H - 12, 28)
    ctx.fill()
    ctx.font = `600 ${LABEL_FONT_PX}px "PingFang SC", "Microsoft YaHei", sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)'
    ctx.fillText(name, LABEL_CANVAS_W / 2, LABEL_CANVAS_H / 2 + 4)
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.generateMipmaps = false // 同环贴图：mip 摊薄细笔画文字 alpha 导致远处不可见
    tex.minFilter = THREE.LinearFilter
    this._labelTextures.set(name, tex)
    return tex
  }

  /** 标签材质按场景名缓存（同一场景名跨站位复用同一份贴图与材质） */
  _getLabelMaterial(name) {
    let mat = this._labelMaterials.get(name)
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({
        map: this._createLabelTexture(name),
        transparent: true,
        depthWrite: false,
      })
      this._labelMaterials.set(name, mat)
    }
    return mat
  }

  /**
   * 按参考站取证结果重建 explore 锚点（CDP 运行时取证 sweep-pin 渲染规则）：
   * - 锚点 = 各 sweep 站位的地面标记，位置固定在 scenes 数据的 marker 点（不随观察位漂移）
   * - 数量 = 5；可见性按连通图：仅当前站位可达（connections）的站位显示锚点，
   *   当前站位自身与不可达站位不建环（参考站 visible=false 同款）
   * - 点击环 = 原地交叉淡化切到该 sweep
   */
  _rebuildHotspotMarkers() {
    // 锚点材质逐 mesh 独立（clone）以承载各自的明暗透明度；label 材质是共享缓存，不能动
    for (const mesh of this.hotspotGroup.children) mesh.material.dispose()
    this.hoveredHotspotId = null
    this.hotspotGroup.clear()
    if (!this.currentSceneId) {
      this.hotspotGroup.visible = false
      return
    }
    // 地面碰撞平面与锚点同层：射线命中点才能与锚点做同一地面坐标的比较
    this.groundPlane.position.set(0, this.floorY, 0)
    const linked = this.connections[this.currentSceneId] || []
    const cur = this.sceneMap.get(this.currentSceneId)
    for (const id of linked) {
      const rec = this.sceneMap.get(id)
      if (!rec || !rec.marker) continue
      const [mx, my, mz] = rec.marker
      const mat = this.hotspotMaterial.clone() // 逐锚点独立材质，互不干扰明暗透明度
      mat.opacity = this.visitedScenes.has(rec.id) ? MARKER_DIM_OPACITY : 1
      const mesh = new THREE.Mesh(this.hotspotGeometry, mat)
      mesh.position.set(mx, my + MARKER_LIFT, mz)
      mesh.userData.sceneId = rec.id
      mesh.userData.isSweep = true
      mesh.userData.point = new THREE.Vector3(mx, rec.position[1], mz)
      // 文字标签：挂在锚点 mesh 下（显隐随锚点同步），摆在锚点朝当前站位一侧的地面上
      const label = new THREE.Mesh(this.labelGeometry, this._getLabelMaterial(rec.name))
      const dirX = cur.marker[0] - mx
      const dirZ = cur.marker[2] - mz
      const len = Math.hypot(dirX, dirZ)
      label.position.set(
        (len > 1e-4 ? dirX / len : 0) * LABEL_OFFSET,
        0,
        (len > 1e-4 ? dirZ / len : 1) * LABEL_OFFSET
      )
      mesh.userData.label = label
      mesh.add(label)
      this.hotspotGroup.add(mesh)
    }
    this.hotspotGroup.visible = this.mode === 'explore'
  }

  /** 每帧更新锚点显隐、明暗渐变与标签朝向：过渡中隐藏；背向视线的锚点隐藏；标签文字顶边始终背向观察位 */
  _updateHotspotMarkers(dt) {
    if (!this.currentSceneId) return
    const cameraDir = this.camera.getWorldDirection(new THREE.Vector3())
    for (const mesh of this.hotspotGroup.children) {
      if (this.switching) {
        mesh.visible = false
        continue
      }
      // 相对眼位方向与视线方向点积判断前后：锚点在身后/侧后方时直接隐藏
      const rel = mesh.position.clone().sub(this.camera.position)
      const facing = rel.normalize().dot(cameraDir)
      mesh.visible = facing > 0.15
      // 对齐参考站"选中高亮"：已访问站位锚点暗淡（0.3），悬停中的锚点恢复高亮（1）；
      // 未访问锚点保持 1（贴图本身柔和，观感天然偏淡）。按实测 ≈300ms 线性渐变过渡
      const mat = mesh.material
      const hovered = this.hoveredHotspotId === mesh.userData.sceneId
      const target = (hovered || !this.visitedScenes.has(mesh.userData.sceneId))
        ? 1 : MARKER_DIM_OPACITY
      if (mat.opacity !== target) {
        const delta = target - mat.opacity
        const speed = ((1 - MARKER_DIM_OPACITY) / MARKER_FADE_MS) * dt // 全明暗跨度走完 ≈300ms
        mat.opacity += Math.sign(delta) * Math.min(Math.abs(delta), speed)
      }
      // 标签绕自身中心旋转：文字顶边指向远离观察位的方向（俯视地面文字的阅读方向），
      // 几何体烘焙 rotateX(-PI/2) 后贴图"上"= 世界 -z，故旋转角 = atan2(-dx, -dz)
      const label = mesh.userData.label
      if (label && mesh.visible) {
        const dx = mesh.position.x + label.position.x - this.camera.position.x
        const dz = mesh.position.z + label.position.z - this.camera.position.z
        if (Math.abs(dx) > 1e-4 || Math.abs(dz) > 1e-4) {
          label.rotation.y = Math.atan2(-dx, -dz)
        }
      }
    }
  }

  /** 户型模式站点标注投影：屏幕坐标 + 朝向角（每帧回调） */
  _updatePlanSites() {
    if (!this.currentSceneId) return
    const w = this.container.clientWidth
    const h = this.container.clientHeight
    const list = []
    for (const scene of this.sceneMap.values()) {
      const vec = new THREE.Vector3(scene.position[0], 0, scene.position[2])
      vec.project(this.orthoCamera)
      // 站点朝向：initialYaw 为方位角语义（从世界 +X 朝 +Z，与引擎 lon 同基准），
      // 世界系 dir = (cos yaw, 0, sin yaw)；正射相机屏幕右 = 世界 +x、屏幕上 = 世界 −z，
      // 屏幕角（0°=上、顺时针）= atan2(dir.x, −dir.z) = atan2(cos yaw, −sin yaw)
      const yaw = scene.initialYaw || 0
      const angleDeg = THREE.MathUtils.radToDeg(Math.atan2(Math.cos(yaw), -Math.sin(yaw)))
      list.push({
        id: scene.id,
        name: scene.name,
        x: (vec.x + 1) / 2 * w,
        y: (1 - vec.y) / 2 * h,
        angleDeg,
        isCurrent: scene.id === this.currentSceneId,
      })
    }
    this.callbacks.onPlanUpdate?.(list)
  }

  /** 经纬度（度）转球面方向向量，与相机 lookAt 使用同一套公式 */
  _sphericalToVector(lonDeg, latDeg) {
    const phi = THREE.MathUtils.degToRad(90 - latDeg)
    const theta = THREE.MathUtils.degToRad(lonDeg)
    return new THREE.Vector3(
      Math.sin(phi) * Math.cos(theta),
      Math.cos(phi),
      Math.sin(phi) * Math.sin(theta)
    )
  }

  /* ---------- 相机更新（每帧） ---------- */

  _updateOrbitCamera() {
    const { yaw, pitch, dist, center } = this.orbit
    const horizontal = dist * Math.cos(pitch)
    this.camera.position.set(
      center.x + horizontal * Math.sin(yaw),
      center.y + dist * Math.sin(pitch),
      center.z + horizontal * Math.cos(yaw)
    )
    this.camera.lookAt(center)
  }

  _updatePlanCamera() {
    const w = this.container.clientWidth
    const h = this.container.clientHeight
    const aspect = w && h ? w / h : 1
    const halfH = this.planFitHalf / this.planZoom
    const halfW = halfH * aspect
    this.orthoCamera.left = -halfW
    this.orthoCamera.right = halfW
    this.orthoCamera.top = halfH
    this.orthoCamera.bottom = -halfH
    this.orthoCamera.position.set(this.planPan.x, PLAN_CAM_HEIGHT, this.planPan.y)
    this.orthoCamera.up.set(0, 0, -1) // 屏幕上方 = 世界 -z（北）
    this.orthoCamera.lookAt(this.planPan.x, 0, this.planPan.y)
    this.orthoCamera.updateProjectionMatrix()
  }

  /* ---------- 交互（按模式分发） ---------- */

  _bindEvents() {
    const el = this.renderer.domElement
    el.style.touchAction = 'none'
    el.addEventListener('pointerdown', this._onPointerDown = (e) => {
      this._dragging = true
      this._moved = 0
      this._lastX = e.clientX
      this._lastY = e.clientY
      el.setPointerCapture(e.pointerId)
    })
    el.addEventListener('pointermove', this._onPointerMove = (e) => {
      if (!this._dragging) {
        this._updateHotspotHover(e) // 未按下时移动指针：探测锚点悬停（暗淡锚点恢复高亮）
        return
      }
      const dx = e.clientX - this._lastX
      const dy = e.clientY - this._lastY
      this._lastX = e.clientX
      this._lastY = e.clientY
      this._moved += Math.abs(dx) + Math.abs(dy)

      if (this.mode === 'explore') {
        if (this.switching) return // 步行过渡中视角由动画接管
        // 灵敏度随 FOV 缩放：放大后拖拽变慢，手感自然
        const factor = 0.12 * (this.fov / BASE_FOV)
        this.lon -= dx * factor
        this.lat += dy * factor
        this.lat = THREE.MathUtils.clamp(this.lat, -85, 85)
      } else if (this.mode === 'dollhouse' && !this.flying) {
        this.orbit.yaw -= dx * 0.006
        this.orbit.pitch = THREE.MathUtils.clamp(this.orbit.pitch + dy * 0.005, ORBIT_PITCH_MIN, ORBIT_PITCH_MAX)
      } else if (this.mode === 'floorplan' && !this.flying) {
        // 正射平移：拖拽内容跟随手指（视点反向移动）
        const worldPerPixel = (2 * this.planFitHalf / this.planZoom) / this.container.clientHeight
        this.planPan.x -= dx * worldPerPixel
        this.planPan.y -= dy * worldPerPixel
      }
    })
    el.addEventListener('pointerup', this._onPointerUp = (e) => {
      if (this._dragging && this._moved < 6) this._handleTap(e)
      this._dragging = false
    })
    el.addEventListener('pointerleave', this._onPointerLeave = () => {
      this._setHoveredHotspot(null) // 指针移出画布：清除悬停高亮
    })
    el.addEventListener('wheel', this._onWheel = (e) => {
      e.preventDefault()
      if (this.flying) return
      if (this.mode === 'explore') {
        this.fov = THREE.MathUtils.clamp(this.fov + e.deltaY * 0.05, MIN_FOV, MAX_FOV)
        this.camera.fov = this.fov
        this.camera.updateProjectionMatrix()
        this.callbacks.onZoomHud?.((BASE_FOV / this.fov).toFixed(1) + 'x')
      } else if (this.mode === 'dollhouse') {
        this.orbit.dist = THREE.MathUtils.clamp(this.orbit.dist * (1 + e.deltaY * 0.001), ORBIT_DIST_MIN, ORBIT_DIST_MAX)
        this.callbacks.onZoomHud?.((this._orbitBaseDist / this.orbit.dist).toFixed(1) + 'x')
      } else if (this.mode === 'floorplan') {
        this.planZoom = THREE.MathUtils.clamp(this.planZoom * (1 - e.deltaY * 0.0012), PLAN_ZOOM_MIN, PLAN_ZOOM_MAX)
        this.callbacks.onZoomHud?.(this.planZoom.toFixed(1) + 'x')
      }
    }, { passive: false })
    window.addEventListener('resize', this._onResize = () => this._resize())
    this._resizeObserver = new ResizeObserver(() => this._resize())
    this._resizeObserver.observe(this.container)
  }

  /**
   * 点按分发：
   * - explore：射线只检测地面碰撞平面（约束：忽略墙面/天花板/全景盒），
   *   命中地面后再就近匹配锚点（阈值内才算点到）；未击中地面不触发任何过渡
   * - dollhouse：点站点圆盘进入全景
   */
  _handleTap(e) {
    if (this.mode === 'explore') {
      if (this.switching) return
      const best = this._pickHotspot(e)
      if (best) {
        // 飞到锚点位置（sweep 站位落定时全景接管，中间点保持模型渲染）
        this.moveTo(best.userData.point, best.userData.sceneId, best.userData.isSweep)
      }
      return
    }
    if (this.mode !== 'dollhouse' || !this._modelReady) return
    const hit = this._raycastAt(e, [...this.siteDisks.values()].map((s) => s.mesh))
    if (hit) this.enterSite(hit.object.userData.sceneId)
  }

  /**
   * 探测屏幕点命中的可见锚点（点击与悬停共用）：
   * 射线只检测地面碰撞平面（约束：忽略墙面/天花板/全景盒），
   * 命中地面后再与锚点（贴地环）做同一地面坐标的就近匹配，阈值内才算命中
   */
  _pickHotspot(e) {
    const hit = this._raycastAt(e, [this.groundPlane])
    if (!hit) return null
    let best = null
    let bestDist = TAP_HIT_RADIUS
    for (const mesh of this.hotspotGroup.children) {
      if (!mesh.visible) continue
      const d = Math.hypot(mesh.position.x - hit.point.x, mesh.position.z - hit.point.z)
      if (d < bestDist) {
        bestDist = d
        best = mesh
      }
    }
    return best
  }

  /** 悬停探测：explore 且非过渡时按指针位置更新悬停锚点，其余情况清除悬停 */
  _updateHotspotHover(e) {
    if (this.mode !== 'explore' || this.switching) {
      this._setHoveredHotspot(null)
      return
    }
    this._setHoveredHotspot(this._pickHotspot(e))
  }

  /** 记录悬停锚点（按场景 id），明暗渐变交由每帧 _updateHotspotMarkers 驱动 */
  _setHoveredHotspot(mesh) {
    const id = mesh ? mesh.userData.sceneId : null
    if (id !== this.hoveredHotspotId) this.hoveredHotspotId = id
  }

  /** 屏幕点 → NDC → raycast，返回首个命中 */
  _raycastAt(e, objects) {
    const rect = this.renderer.domElement.getBoundingClientRect()
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    )
    this._raycaster.setFromCamera(ndc, this.camera)
    return this._raycaster.intersectObjects(objects, false)[0]
  }

  _removeEvents() {
    const el = this.renderer.domElement
    el.removeEventListener('pointerdown', this._onPointerDown)
    el.removeEventListener('pointermove', this._onPointerMove)
    el.removeEventListener('pointerup', this._onPointerUp)
    el.removeEventListener('pointerleave', this._onPointerLeave)
    el.removeEventListener('wheel', this._onWheel)
    window.removeEventListener('resize', this._onResize)
    this._resizeObserver?.disconnect()
  }

  _resize() {
    const w = this.container.clientWidth
    const h = this.container.clientHeight
    if (!w || !h) return
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
  }

  _loop() {
    if (!this.running) return
    requestAnimationFrame(() => this._loop())
    const now = performance.now()
    // 帧时长（ms）：首帧取 60fps 名义值；切后台回来 dt 巨大，clamp 防明暗渐变瞬跳
    const dt = this._lastFrameTime == null ? 16.7 : Math.min(now - this._lastFrameTime, 50)
    this._lastFrameTime = now

    if (this.mode === 'explore') {
      // 相机位于第一人称眼位（_pos 即当前站点站位；sweep 飞行中沿 A→B 插值，落定即站位）
      this.camera.position.copy(this._pos)
      // lookAt 的参数是"要看向的世界坐标点"而非方向向量：
      // 必须传 相机位置 + 视线方向。直接传方向向量时，相机一旦离开原点
      // 就会始终回头看原点，视角随位移持续漂移（旋转/抖动的根因）
      const dir = this._sphericalToVector(this.lon, this.lat)
      this.camera.lookAt(
        this.camera.position.x + dir.x,
        this.camera.position.y + dir.y,
        this.camera.position.z + dir.z
      )
      // 全景盒无条件贴眼跟随：眼位插值（飞行期）由 shader 透视补偿吸收，
      // 盒面深度处画面与真实世界逐像素对齐，无需暂停贴眼
      this.panoBox.position.copy(this.camera.position)
      this.renderer.render(this.scene, this.camera)
      this._updateHotspotMarkers(dt)
    } else if (this.mode === 'dollhouse') {
      this._updateOrbitCamera()
      this.renderer.render(this.scene, this.camera)
    } else if (this.mode === 'floorplan') {
      this._updatePlanCamera()
      this.renderer.render(this.scene, this.orthoCamera)
      this._updatePlanSites()
    }
  }

  /** 递归释放一个对象树的 geometry / material / texture */
  _disposeObject(root) {
    root.traverse((obj) => {
      obj.geometry?.dispose?.()
      const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : [])
      mats.forEach((m) => {
        Object.values(m).forEach((v) => {
          if (v && v.isTexture) v.dispose()
        })
        m.dispose()
      })
    })
  }
}
