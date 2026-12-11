const fs = require('node:fs/promises')
const path = require('node:path')

const TOUR_MANIFEST = 'tour.json'

function requireWithin(root, file) {
  const relative = path.relative(root, file)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('漫游文件必须位于所选数据目录内')
  }
}

async function resolveImage(directory, relativePath) {
  if (typeof relativePath !== 'string' || path.isAbsolute(relativePath) || !/\.(jpe?g|png)$/i.test(relativePath)) {
    throw new Error('漫游图片必须使用相对路径')
  }
  const file = path.resolve(directory, relativePath)
  requireWithin(directory, file)
  const resolved = await fs.realpath(file)
  requireWithin(directory, resolved)
  if (!(await fs.stat(resolved)).isFile()) throw new Error('漫游图片不存在')
  return resolved
}

const isVector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)

async function readProjectTour(rootPath, selection) {
  const root = await fs.realpath(rootPath)
  const selected = await fs.realpath(selection)
  requireWithin(root, selected)
  const directory = (await fs.stat(selected)).isDirectory()
  if (!directory && path.basename(selected).toLowerCase() !== TOUR_MANIFEST) {
    throw new Error('请选择漫游目录或 tour.json')
  }
  const manifest = await fs.realpath(directory ? path.join(selected, TOUR_MANIFEST) : selected)
  requireWithin(root, manifest)
  if (directory) requireWithin(selected, manifest)
  const assetRoot = path.dirname(manifest)
  const raw = await fs.readFile(manifest, 'utf8')
  const data = JSON.parse(raw.replace(/^\uFEFF/, ''))
  if (!Array.isArray(data?.scenes) || data.scenes.length === 0 || !data.connections) {
    throw new Error('tour.json 缺少站点或连通关系')
  }

  const ids = new Set()
  const scenes = await Promise.all(data.scenes.map(async scene => {
    if (typeof scene?.id !== 'string' || !scene.id || ids.has(scene.id) ||
        !isVector(scene.position) || !isVector(scene.marker) ||
        !Array.isArray(scene.rotation) || scene.rotation.length !== 3 || !scene.rotation.every(isVector)) {
      throw new Error('tour.json 包含无效或重复的站点位姿')
    }
    ids.add(scene.id)
    return {
      id: scene.id,
      name: typeof scene.name === 'string' && scene.name ? scene.name : scene.id,
      position: scene.position,
      marker: scene.marker,
      rotation: scene.rotation,
      panorama: await resolveImage(assetRoot, scene.panorama),
    }
  }))

  const connections = Object.fromEntries(scenes.map(({ id }) => {
    const links = data.connections[id]
    return [id, Array.isArray(links) ? links.filter(target => target !== id && ids.has(target)) : []]
  }))
  // Current exports omit the floorplan field and place this optional image next to the manifest.
  const floorplan = await resolveImage(assetRoot, data.floorplan || 'floorplan.png').catch(error => {
    if (error.code === 'ENOENT') return ''
    throw error
  })

  return { scenes, connections, floorplan, status: data.status }
}

module.exports = { TOUR_MANIFEST, readProjectTour }
