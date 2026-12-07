// 真实全景漫游数据（tour.json 数据包）→ 引擎场景数据装配
//
// 数据契约（对照 docs/全景漫游数据对接说明-示例对照版.md）：
// - scenes[]：{ id, name, position[3], marker[3], rotation（3×3 行优先 R_world_from_station）,
//   cubemap[6]（文件名，px,nx,py,ny,pz,nz 面序）}
// - 坐标系：y-up 世界系；position 为相机眼位（y≈1.43 相机高），marker 为地面站位点（y=0）
// - cubemap 按世界系朝向存储（GL 标准采样，立方体框架 = 世界系绕 Y 转 180°），
//   无需逐场景旋转补偿（panoMode='world'，见 PanoramaViewer._panoRotVec）
//
// 朝向定标：manifest 自带的 initialYaw/landingLon 为流水线自估值，实测偏差大
//（最多约 171°），不采用；一律由 rotation 第 0 列（站点 forward 轴在世界系的方向）
// 推导方位角 yaw = atan2(col0.z, col0.x)（三站 gnomonic 条带拟合实证，精确命中）

import { localfileUrl } from '../api/ipc'

// 户型俯视图（floorplan.png）像素→世界坐标标定系数。
// floorplan.png 是同事用点云 1m 高度切片渲染的正射俯视图（matplotlib，2160×1800），
// 站点以 tab10 彩色圆点画在真实坐标处；由 7 个圆点像素中心 ↔ tour.json marker
// 最小二乘拟合标定（残差 ≤0.5px，纯缩放+平移无旋转，比例 59.4 px/m）：
//   u = 59.4017·x + 0.0466·z + 1315.164
//   v = 0.0208·x + 59.4063·z + 968.644
// 引擎按纹理实际尺寸反算图像四角世界坐标铺设地面平面；数据包更换底图后需重新标定
const PLAN_PIXEL_TO_WORLD = {
  a11: 0.016835, a12: -0.000013, bx: -22.1274, // x = a11·u + a12·v + bx
  a21: -0.000006, a22: 0.016833, bz: -16.2977, // z = a21·u + a22·v + bz
}

/** 站点 forward 方位角（弧度，从世界 +X 朝 +Z，与引擎 lon 同基准）：rotation 第 0 列推导 */
function yawFromRotation(rotation) {
  if (!Array.isArray(rotation) || rotation.length < 3) return 0
  return Math.atan2(rotation[2][0], rotation[0][0])
}

/**
 * 组装真实漫游数据：
 * @param {string} rootPath 数据包根目录（IPC tour:load-data 返回，tour.json 所在）
 * @param {Object} manifest tour.json 解析内容
 * @param {string} markerRingPath 锚点环贴图绝对路径（IPC 返回，应用常驻资源）
 * @param {string|null} [floorPlanPath] 户型俯视图绝对路径（数据包 floorplan.png，缺省无）
 * @returns {{ scenes, connections, modelUrl, markerRingUrl, floorY, panoMode, planImage }}
 */
export function buildTourFromManifest(rootPath, manifest, markerRingPath, floorPlanPath) {
  if (!manifest || !Array.isArray(manifest.scenes) || manifest.scenes.length === 0) {
    throw new Error('tour.json 缺少 scenes 场景数据')
  }

  const scenes = manifest.scenes.map((s) => {
    if (!Array.isArray(s.cubemap) || s.cubemap.length < 6) {
      throw new Error(`场景 ${s.id} 的 cubemap 六面图不完整`)
    }
    const yawRad = yawFromRotation(s.rotation)
    return {
      id: s.id,
      name: s.name || s.id,
      position: s.position,
      marker: s.marker,
      initialYaw: yawRad,
      cubemap: s.cubemap.map((file) => localfileUrl(`${rootPath}/${file}`)),
      // 落定朝向 = forward 方位角换算成度（引擎 lon 为度、方位角 +X→+Z）
      landingLon: (yawRad * 180) / Math.PI,
    }
  })

  // 连通名单：manifest 与引擎同为 { sceneId: [相邻 sceneId] } 结构，原样透传
  const connections = {}
  for (const [id, linked] of Object.entries(manifest.connections || {})) {
    connections[id] = Array.isArray(linked) ? linked : []
  }

  return {
    scenes,
    connections,
    modelUrl: null, // 数据包暂无 glb 沙盘模型：沙盘/户型视角入口由 UI 隐藏（后续补模型即恢复）
    markerRingUrl: localfileUrl(markerRingPath),
    floorY: 0,      // marker 落在 y=0 地面
    panoMode: 'world',
    // 户型俯视图（可选）：数据包根目录 floorplan.png 存在时启用，
    // 作为户型视角无 glb 沙盘时的底图（demo 数据无此图，走模型俯视）
    planImage: floorPlanPath
      ? { url: localfileUrl(floorPlanPath), calib: PLAN_PIXEL_TO_WORLD }
      : null,
  }
}
