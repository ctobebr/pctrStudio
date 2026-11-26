/**
 * 渲染核心（从手机端 rendererCore.js 移植，桌面适配）
 * - 去掉 vant toast / logger 依赖
 * - 新增 addPointsFromArrays：批量写入 Float32Array（避免百万级中间对象）
 * - 新增 fitCameraToBounds：按包围盒自适应俯视相机（手机端为固定 80m 高度）
 * - 交互调优：移除滚转阻尼回正（松手即停），修复轨迹球帧间丢步导致的旋转偏慢
 */
import * as THREE from 'three'
import { TrackballControls } from 'three/examples/jsm/controls/TrackballControls'
import { ViewHelper } from 'three/examples/jsm/helpers/ViewHelper'

// 旋转速度增益：π·(宽/高) 是与 OrbitControls 对齐的基准，实测仍偏慢，
// 按用户反馈统一乘 1.5（360° 约需 1/3 屏宽的拖距）
const ROTATE_SPEED_GAIN = 1.5

export function createRendererCore({ container, config, bufferManager, colorCalculator }) {
  let scene = null
  let camera = null
  let renderer = null
  let controls = null
  let pointCloud = null
  let pointsMaterial = null
  let gridHelper = null
  let viewHelper = null
  let animationId = null
  let currentPointCount = 0

  let lastFrameTime = 0
  let lastAnimateTime = 0
  let targetFps = config.targetFps
  let frameInterval = 1000 / targetFps
  let needsRender = true
  let onError = () => {}

  // 轴球动画结束后的 up 同步用临时向量
  const _upSyncEye = new THREE.Vector3()

  function init() {
    const pixelRatio = Math.min(window.devicePixelRatio, config.pixelRatioMax)

    scene = new THREE.Scene()
    scene.background = new THREE.Color(0x0d1117)

    camera = new THREE.PerspectiveCamera(
      config.cameraFov,
      Math.max(container.clientWidth / Math.max(container.clientHeight, 1), 0.1),
      0.1,
      2000,
    )
    camera.position.set(0, 80, 0.001)
    camera.lookAt(0, 0, 0)

    renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
    })
    renderer.setPixelRatio(pixelRatio)
    renderer.setSize(container.clientWidth, container.clientHeight)
    container.appendChild(renderer.domElement)

    pointsMaterial = new THREE.PointsMaterial({
      size: config.pointSize,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: false,
      opacity: 1.0,
    })

    const geometry = bufferManager.getGeometry()
    pointCloud = new THREE.Points(geometry, pointsMaterial)
    pointCloud.frustumCulled = false

    gridHelper = new THREE.GridHelper(40, 20, 0x30363d, 0x21262d)
    scene.add(gridHelper)

    // 角落导航轴（ViewHelper HUD）：以独立视口叠加渲染在右下角，不进主场景深度、
    // 不受点云遮挡与细线锯齿影响——替代原场景内 AxesHelper（1px 细线在
    // antialias:false + 百万点深度遮挡下会持续闪烁）
    renderer.autoClear = false
    viewHelper = new ViewHelper(camera, renderer.domElement)
    viewHelper.setLabels('X', 'Y', 'Z')

    // 命中检测必须先于控制器注册：命中轴球时用 stopImmediatePropagation
    // 拦下事件，避免同一拖拽同时触发视角旋转
    renderer.domElement.addEventListener('pointerdown', onViewHelperPointerDown)

    // 轨迹球控制（TrackballControls）：拖拽即连续旋转，俯仰可越过极点继续转，
    // 实现水平/垂直任意方向 360° 旋转；OrbitControls 的球坐标模型在极点处
    // 数学退化，垂直方向最多只能 180°，无法满足"无限旋转"需求。
    // 取舍：原生轨迹球旋转会带动相机 up（滚转），地平线可能随旋转倾斜——
    // "地平线恒水平"与"越过极点无限旋转"数学上不可兼得（毛球定理），
    // 点"重置视角"即可恢复水平
    controls = new TrackballControls(camera, renderer.domElement)
    syncRotateSpeed() // 速度按当前宽高比标定并乘增益，见 syncRotateSpeed 注释
    controls.zoomSpeed = 1.0
    controls.panSpeed = 2.0 // 默认 0.3 手感过慢，对齐原 OrbitControls 的平移速度
    // 静态模式：拖多少转多少，松手即停。默认的 dynamicDamping 会保留 18°+ 的
    // 惯性过冲——俯视姿态轻拖即翻过水平视角，网格从"立起的地板"变成"倒扣的
    // 天花板"，体感"网格转上去又突然掉下来"，且松手后画面仍自转，无法精确停位
    controls.staticMoving = true
    controls.minDistance = 0.5
    controls.maxDistance = 500
    controls.keys = [] // 关闭 A/S/D 键盘组合模式，避免在输入框打字后误触切换拖拽行为
    controls.addEventListener('change', () => {
      markNeedsRender()
    })

    // 垂直灵敏度对齐水平：轨迹球把 x/y 像素位移按同一比例（2/宽度）归一，
    // 两轴换算一致；但"从屏幕中心拖到边缘"的垂直行程只有水平的一半左右
    // （宽屏更悬殊），体感垂直明显更慢。给 y 乘以宽高比，使两轴"中心拖到
    // 边缘"的旋转角一致；实时读取容器尺寸，窗口变化自动跟随
    const baseGetMouseOnCircle = controls._getMouseOnCircle.bind(controls)
    controls._getMouseOnCircle = (pageX, pageY) => {
      const v = baseGetMouseOnCircle(pageX, pageY)
      if (container.clientHeight > 0) {
        v.y *= container.clientWidth / container.clientHeight
      }
      return v
    }

    // 拖拽位移帧间累积：原生 onMouseMove 在每个 pointermove 都把 _movePrev
    // 重置为 _moveCurr，一帧内到达的多个事件只剩最后一个位移——鼠标上报率
    // 高于帧率（常见 125Hz+）时大部分拖拽位移被丢弃，旋转显著偏慢。改为只
    // 推进 _moveCurr，update() 时一次性应用 _moveCurr-_movePrev 的全部累积
    // 位移（字面量对应 TrackballControls 内部 _STATE：0=ROTATE，-1=NONE）
    const baseOnMouseMove = controls._onMouseMove.bind(controls)
    controls._onMouseMove = (event) => {
      const state = controls.keyState !== -1 ? controls.keyState : controls.state
      if (state === 0 && !controls.noRotate) {
        controls._moveCurr.copy(controls._getMouseOnCircle(event.pageX, event.pageY))
        return
      }
      baseOnMouseMove(event)
    }

    // 共享引用：点击轴球切换视角时，以当前轨道目标点为轴心
    viewHelper.center = controls.target

    animate()
  }

  function onViewHelperPointerDown(event) {
    if (!viewHelper || event.button !== 0) return
    if (viewHelper.handleClick(event)) {
      event.stopImmediatePropagation()
      markNeedsRender()
    }
  }

  // —— 旋转速度校准 ——
  // 轨迹球把拖拽位移按 2/宽度 归一（y 轴另乘宽高比拉平两轴行程），满屏拖拽
  // = 2 单位 = 2·rotateSpeed 弧度。π·(宽/高) 为与 OrbitControls 对齐的基准，
  // 实测仍偏慢，统一乘 ROTATE_SPEED_GAIN 加快。
  // 窗口尺寸变化时宽高比改变，需在 onResize 中重新调用
  function syncRotateSpeed() {
    if (!controls || container.clientHeight <= 0) return
    controls.rotateSpeed = ROTATE_SPEED_GAIN * Math.PI * (container.clientWidth / container.clientHeight)
  }

  function addPoints(newPoints) {
    if (!Array.isArray(newPoints) || newPoints.length === 0) return
    if (!isWebGLContextValid()) return

    if (currentPointCount === 0 && !scene.children.includes(pointCloud)) {
      scene.add(pointCloud)
    }
    if (currentPointCount + newPoints.length > config.maxPoints) {
      console.warn(`[RendererCore] 点云数量已达上限 ${config.maxPoints} 点`)
      return
    }
    bufferManager.ensureCapacity(newPoints.length, currentPointCount)

    let minY = Infinity
    let maxY = -Infinity
    for (const p of newPoints) {
      if (p.y < minY) minY = p.y
      if (p.y > maxY) maxY = p.y
    }
    colorCalculator.updateYRange(minY, maxY)

    const geometry = bufferManager.getGeometry()
    const posArr = geometry.attributes.position.array
    const colArr = geometry.attributes.color.array
    let offset = currentPointCount * 3

    for (let i = 0; i < newPoints.length; i++) {
      const p = newPoints[i]
      posArr[offset] = p.x
      posArr[offset + 1] = p.y
      posArr[offset + 2] = p.z
      if (p.r !== undefined && p.g !== undefined && p.b !== undefined) {
        colArr[offset] = p.r
        colArr[offset + 1] = p.g
        colArr[offset + 2] = p.b
      } else {
        const color = colorCalculator.getColorByHeight(p.y)
        colArr[offset] = color.r
        colArr[offset + 1] = color.g
        colArr[offset + 2] = color.b
      }
      offset += 3
    }

    currentPointCount += newPoints.length
    geometry.attributes.position.needsUpdate = true
    geometry.attributes.color.needsUpdate = true
    bufferManager.updateDrawRange(currentPointCount)
    markNeedsRender()
  }

  /**
   * 批量写入展平的 xyz Float32Array（长度 = count*3）
   * @param {Float32Array|null} colors 顶点色（长度 = count*3，0-1）；为空时按高度着色
   */
  function addPointsFromArrays(xyz, count, colors = null) {
    if (!count || !isWebGLContextValid()) return 0

    if (currentPointCount === 0 && !scene.children.includes(pointCloud)) {
      scene.add(pointCloud)
    }
    const accepted = Math.min(count, config.maxPoints - currentPointCount)
    if (accepted <= 0) {
      console.warn(`[RendererCore] 点云数量已达上限 ${config.maxPoints} 点`)
      return 0
    }
    bufferManager.ensureCapacity(accepted, currentPointCount)

    if (!colors) {
      // 高度着色需要先求 y 范围；顶点色模式无需
      let minY = Infinity
      let maxY = -Infinity
      for (let i = 0; i < accepted; i++) {
        const y = xyz[i * 3 + 1]
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
      colorCalculator.updateYRange(minY, maxY)
    }

    const geometry = bufferManager.getGeometry()
    const posArr = geometry.attributes.position.array
    const colArr = geometry.attributes.color.array
    let offset = currentPointCount * 3

    for (let i = 0; i < accepted; i++) {
      posArr[offset] = xyz[i * 3]
      posArr[offset + 1] = xyz[i * 3 + 1]
      posArr[offset + 2] = xyz[i * 3 + 2]
      if (colors) {
        colArr[offset] = colors[i * 3]
        colArr[offset + 1] = colors[i * 3 + 1]
        colArr[offset + 2] = colors[i * 3 + 2]
      } else {
        const color = colorCalculator.getColorByHeight(xyz[i * 3 + 1])
        colArr[offset] = color.r
        colArr[offset + 1] = color.g
        colArr[offset + 2] = color.b
      }
      offset += 3
    }

    currentPointCount += accepted
    geometry.attributes.position.needsUpdate = true
    geometry.attributes.color.needsUpdate = true
    bufferManager.updateDrawRange(currentPointCount)
    markNeedsRender()
    return accepted
  }

  /**
   * 按包围盒自适应相机（俯视）与网格位置
   */
  function fitCameraToBounds(bounds) {
    if (!camera || !bounds) return
    const sizeX = Math.max(bounds.maxX - bounds.minX, 0.1)
    const sizeZ = Math.max(bounds.maxZ - bounds.minZ, 0.1)
    const sizeY = Math.max(bounds.maxY - bounds.minY, 0.1)
    const cx = (bounds.minX + bounds.maxX) / 2
    const cy = (bounds.minY + bounds.maxY) / 2
    const cz = (bounds.minZ + bounds.maxZ) / 2

    const span = Math.max(sizeX, sizeZ)
    const dist = Math.max(span * 1.4, sizeY * 2, 5)

    camera.position.set(cx, cy + dist, cz + dist * 0.02)
    camera.up.set(0, 1, 0) // 复位滚转，保证自适应后地平线水平
    controls.target.set(cx, cy, cz)
    controls.minDistance = 0.5
    controls.maxDistance = dist * 5
    controls.update()

    // 网格贴着点云底部
    const gridSize = Math.max(span * 2, 10)
    scene.remove(gridHelper)
    gridHelper.geometry.dispose()
    gridHelper = new THREE.GridHelper(gridSize, 20, 0x30363d, 0x21262d)
    gridHelper.position.set(cx, bounds.minY, cz)
    scene.add(gridHelper)

    markNeedsRender()
  }

  function resetPointCloud() {
    if (scene && pointCloud && scene.children.includes(pointCloud)) {
      scene.remove(pointCloud)
    }
    currentPointCount = 0
    colorCalculator.resetYRange()
    bufferManager.reset()
    // reset() 重建了几何体，必须重新绑定到网格，否则数据写入新缓冲、渲染的仍是旧缓冲
    if (pointCloud) {
      pointCloud.geometry = bufferManager.getGeometry()
    }
    // 场景已变更，必须标记重绘；否则画布停留在上一帧，旧点云残影直到鼠标移动才消失
    markNeedsRender()
  }

  function setTargetFps(fps) {
    if (typeof fps !== 'number' || fps <= 0) return
    targetFps = fps
    frameInterval = 1000 / targetFps
  }

  /**
   * 调整点云点大小（仅改材质 uniform，不重建缓冲，实时生效）
   */
  function setPointSize(size) {
    if (!pointsMaterial) return
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return
    pointsMaterial.size = size
    markNeedsRender()
  }

  function getCurrentPointCount() {
    return currentPointCount
  }

  function markNeedsRender() {
    needsRender = true
  }

  function isWebGLContextValid() {
    if (!renderer) return false
    try {
      const gl = renderer.getContext()
      return gl != null && !gl.isContextLost()
    } catch {
      return false
    }
  }

  function animate() {
    animationId = requestAnimationFrame(animate)

    const time = performance.now()
    const delta = lastAnimateTime > 0 ? (time - lastAnimateTime) / 1000 : 0
    lastAnimateTime = time
    if (time - lastFrameTime < frameInterval) return

    try {
      if (!isWebGLContextValid()) {
        if (animationId) {
          cancelAnimationFrame(animationId)
          animationId = null
        }
        return
      }
      if (controls) {
        controls.update()
      }
      if (viewHelper && viewHelper.animating) {
        viewHelper.update(delta)
        if (!viewHelper.animating) {
          // 轴球动画直接写 camera.quaternion，结束后把 up 同步为实际姿态，
          // 否则下一次拖拽按旧 up 计算轨迹球旋转轴会偏斜。正俯/仰视姿态下
          // up 会与视线平行退化，用世界轴在视线垂直平面上的投影兜底
          camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion)
          _upSyncEye.copy(camera.position).sub(controls.target).normalize()
          if (Math.abs(camera.up.dot(_upSyncEye)) > 0.999) {
            camera.up.set(1, 0, 0).addScaledVector(_upSyncEye, -_upSyncEye.x)
            if (camera.up.lengthSq() < 1e-8) {
              camera.up.set(0, 0, 1).addScaledVector(_upSyncEye, -_upSyncEye.z)
            }
            camera.up.normalize()
          }
        }
        markNeedsRender() // 导航轴视角动画期间持续重绘，动画结束后自动停止
      }
      if (needsRender) {
        // autoClear 已关闭，手动管理：先清屏渲染主场景，再叠加角落导航轴
        renderer.clear()
        renderer.render(scene, camera)
        viewHelper.render(renderer) // 内部完成 clearDepth 与视口保存/恢复
        needsRender = false
      }
      lastFrameTime = time
    } catch (err) {
      console.error('[RendererCore] 渲染循环异常', err)
      if (animationId) {
        cancelAnimationFrame(animationId)
        animationId = null
      }
      onError(err)
    }
  }

  function onResize() {
    if (!camera || !renderer || container.clientWidth <= 0 || container.clientHeight <= 0) return
    camera.aspect = container.clientWidth / container.clientHeight
    camera.updateProjectionMatrix()
    renderer.setSize(container.clientWidth, container.clientHeight)
    // 轨迹球依赖容器矩形映射拖拽坐标，尺寸变化后必须刷新；旋转速度系数按宽高比换算，需同步重算
    if (controls) {
      controls.handleResize()
      syncRotateSpeed()
    }
    markNeedsRender()
  }

  function dispose() {
    if (animationId) {
      cancelAnimationFrame(animationId)
      animationId = null
    }
    if (pointCloud) {
      pointCloud.geometry?.dispose?.()
      pointCloud = null
    }
    if (pointsMaterial) {
      pointsMaterial.dispose()
      pointsMaterial = null
    }
    if (gridHelper) {
      gridHelper.geometry.dispose()
      gridHelper = null
    }
    if (viewHelper) {
      viewHelper.dispose()
      viewHelper = null
    }
    if (controls) {
      controls.dispose()
      controls = null
    }
    if (renderer) {
      renderer.domElement.removeEventListener('pointerdown', onViewHelperPointerDown)
      renderer.dispose()
      if (renderer.domElement && renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement)
      }
      renderer = null
    }
    scene = null
    camera = null
  }

  return {
    init,
    addPoints,
    addPointsFromArrays,
    resetPointCloud,
    setTargetFps,
    setPointSize,
    markNeedsRender,
    isWebGLContextValid,
    onResize,
    fitCameraToBounds,
    getCurrentPointCount,
    dispose,
    setErrorHandler(fn) {
      onError = fn || (() => {})
    },
  }
}
