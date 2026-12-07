// 全景漫游演示数据（移植自 E:\vr-panorama 的 jimu demo 项目）
// 注意：本文件与 resources/tour-demo/ 均为临时调试数据，同事真实漫游数据
//（tour.json 数据包）接入调试完成后必须整体删除，不得随应用分发。
//
// 坐标系约定（与 vr-panorama 保持一致）：
// - jimu 原始数据为 z-up（原点在扫描仪光学中心，地面 z ≈ -1.47）
// - position/marker 已按 (x, y, z)jimu -> (x, z, -y)three 换算（绕 X 轴 -90°），与沙盘 glb 世界坐标对齐
// - initialYaw 由原始 rotation 四元数经 quatToYaw 导出，禁止手填角度

import { localfileUrl } from '../api/ipc'

/** jimu z-up 四元数 -> three y-up 初始朝向（弧度，绕 Y 轴）
 *  原理：jimu 系 forward = q·(1,0,0)，映射到 three 后的 xz 平面方位角
 */
function quatToYaw({ x, y, z, w }) {
  const vx = 1 - 2 * (y * y + z * z)
  const vy = 2 * (w * z + x * y)
  // jimu -> three: (vx, vy, vz) -> (vx, vz, -vy)；lon 系统角 = atan2(fz, fx)
  return Math.atan2(-vy, vx)
}

/** 由六面图绝对路径组生成 cubemap URL 数组（数组序 = three.js 材质面序 px,nx,py,ny,pz,nz） */
function cubemapUrls(rootPath, index) {
  const face = (axis) => localfileUrl(`${rootPath}/panoramas/s${index}_${axis}.jpg`)
  return ['px', 'nx', 'py', 'ny', 'pz', 'nz'].map(face)
}

/**
 * 组装演示漫游数据：
 * @param {string} rootPath demo 资源根目录（IPC tour:load-demo 返回）
 * @returns {{ scenes, connections, modelUrl, markerRingUrl }}
 */
export function buildDemoTour(rootPath) {
  const scenes = [
    {
      id: 's0',
      name: '主展通道',
      position: [-2.50193, 0.09276, 3.97944],
      marker: [-2.50193, -1.3820, 3.97944],
      initialYaw: quatToYaw({ x: -0.003389, y: 0.000433, z: -0.055214, w: 0.998468 }),
      cubemap: cubemapUrls(rootPath, 0),
      landingLon: 0,
    },
    {
      id: 's1',
      name: '箱式产品展区',
      position: [-4.95391, 0.0783, -0.60471],
      marker: [-4.95391, -1.39874, -0.60471],
      initialYaw: quatToYaw({ x: -0.005136, y: -0.001076, z: -0.063286, w: 0.997988 }),
      cubemap: cubemapUrls(rootPath, 1),
      landingLon: 0,
    },
    {
      id: 's2',
      name: '虚拟仿真展区',
      position: [-5.01492, 0.11756, 2.52566],
      marker: [-5.01492, -1.35996, 2.52566],
      initialYaw: quatToYaw({ x: -0.004416, y: -0.000478, z: -0.038784, w: 0.99925 }),
      cubemap: cubemapUrls(rootPath, 2),
      landingLon: 0,
    },
    {
      id: 's3',
      name: '手持产品展区',
      position: [0, 0, 0],
      marker: [0, -1.48815, 0],
      initialYaw: quatToYaw({ x: 0, y: 0, z: 0, w: 1 }),
      cubemap: cubemapUrls(rootPath, 3),
      landingLon: 0,
    },
    {
      id: 's4',
      name: '医疗产品展区',
      position: [1.03106, 0.02792, 3.81169],
      marker: [1.03106, -1.44824, 3.81169],
      initialYaw: quatToYaw({ x: -0.003428, y: 0.000508, z: -0.013019, w: 0.999919 }),
      cubemap: cubemapUrls(rootPath, 4),
      // 落定基准图定标：荣誉墙在左、拱门居中、右缘大屏微露（运行时实测扫 lon = 345°）
      landingLon: 345,
    },
  ]

  // 连通名单（jimu neighbors 无向图换算）：
  // 0:[1,2,4] 1:[0,2,3] 2:[0,1,3,4] 3:[1,2,4] 4:[0,2,3]
  const connections = {
    s0: ['s1', 's2', 's4'],
    s1: ['s0', 's2', 's3'],
    s2: ['s0', 's1', 's3', 's4'],
    s3: ['s1', 's2', 's4'],
    s4: ['s0', 's2', 's3'],
  }

  return {
    scenes,
    connections,
    modelUrl: localfileUrl(`${rootPath}/models/jimu.glb`),
    markerRingUrl: localfileUrl(`${rootPath}/marker_ring.png`),
    // 底部站点条展示顺序：按地面锚点俯视顺时针排列（真实数据无此字段，按 tour.json 场景序）
    bannerOrder: ['s0', 's2', 's1', 's3', 's4'],
  }
}
