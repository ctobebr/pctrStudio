const vertexSource = `
  attribute vec2 position;
  varying vec2 screen;
  void main() {
    screen = position;
    gl_Position = vec4(position, 0.0, 1.0);
  }
`

// Same ERP sampling and shared projection sphere as the accepted offline experiment.
const fragmentSource = `
  precision highp float;
  varying vec2 screen;
  uniform sampler2D photo0, photo1;
  uniform mat3 local0, local1;
  uniform vec3 forward, right, up;
  uniform vec3 eye, station0, station1, proxyCenter;
  uniform float proxyRadius, aspect, scale, blend;

  vec3 sampleERP(sampler2D photo, mat3 local, vec3 worldRay) {
    vec3 ray = normalize(local * worldRay);
    vec2 uv = vec2(atan(ray.y, ray.x) / 6.28318530718 + 0.5,
                   0.5 + asin(clamp(ray.z, -1.0, 1.0)) / 3.14159265359);
    return texture2D(photo, uv).rgb;
  }

  void main() {
    vec3 ray = forward + right * screen.x * aspect * scale + up * screen.y * scale;
    if (proxyRadius == 0.0) {
      gl_FragColor = vec4(sampleERP(photo0, local0, ray), 1.0);
    } else {
      vec3 direction = normalize(ray);
      vec3 offset = eye - proxyCenter;
      float along = dot(offset, direction);
      float depth = sqrt(along * along + proxyRadius * proxyRadius - dot(offset, offset)) - along;
      vec3 surface = eye + depth * direction;
      vec3 from = sampleERP(photo0, local0, surface - station0);
      vec3 to = sampleERP(photo1, local1, surface - station1);
      gl_FragColor = vec4(mix(from, to, blend), 1.0);
    }
  }
`

export function viewBasis({ yaw, pitch, fov }) {
  const cosPitch = Math.cos(pitch)
  const sinPitch = Math.sin(pitch)
  const cosYaw = Math.cos(yaw)
  const sinYaw = Math.sin(yaw)
  return {
    forward: [cosPitch * cosYaw, sinPitch, cosPitch * sinYaw],
    right: [-sinYaw, 0, cosYaw],
    up: [-sinPitch * cosYaw, cosPitch, -sinPitch * sinYaw],
    scale: Math.tan(fov * Math.PI / 360),
  }
}

function compile(gl, type, source) {
  const shader = gl.createShader(type)
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const reason = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`全景着色器编译失败：${reason}`)
  }
  return shader
}

export function createTourRenderer(canvas) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false })
  if (!gl) throw new Error('无法启用 WebGL')

  const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource)
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource)
  const program = gl.createProgram()
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const reason = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error(`全景着色器链接失败：${reason}`)
  }
  gl.useProgram(program)
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  const position = gl.getAttribLocation(program, 'position')
  gl.enableVertexAttribArray(position)
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
  const uniforms = Object.fromEntries([
    'photo0', 'photo1', 'local0', 'local1', 'forward', 'right', 'up', 'aspect', 'scale', 'blend',
    'eye', 'station0', 'station1', 'proxyCenter', 'proxyRadius',
  ].map(name => [name, gl.getUniformLocation(program, name)]))
  gl.uniform1i(uniforms.photo0, 0)
  gl.uniform1i(uniforms.photo1, 1)

  let disposed = false
  const textures = new Map()

  async function loadTexture(id, url) {
    if (textures.has(id)) {
      const cached = textures.get(id)
      textures.delete(id)
      textures.set(id, cached)
      return
    }
    const image = new Image()
    image.src = url
    await image.decode()
    if (disposed) return
    const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    const largest = Math.max(image.width, image.height)
    let source = image
    if (largest > maxSize) {
      source = document.createElement('canvas')
      source.width = Math.floor(image.width * maxSize / largest)
      source.height = Math.floor(image.height * maxSize / largest)
      source.getContext('2d').drawImage(image, 0, 0, source.width, source.height)
    }
    const texture = gl.createTexture()
    if (!texture) throw new Error('无法创建全景纹理')
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source)
    if (gl.getError() !== gl.NO_ERROR) {
      gl.deleteTexture(texture)
      throw new Error('全景图无法载入显卡')
    }
    const powerOfTwo = n => (n & (n - 1)) === 0
    const wrap = powerOfTwo(source.width) && powerOfTwo(source.height) ? gl.REPEAT : gl.CLAMP_TO_EDGE
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    textures.set(id, texture)
  }

  function bind(slot, scene) {
    gl.activeTexture(gl.TEXTURE0 + slot)
    gl.bindTexture(gl.TEXTURE_2D, textures.get(scene.id))
    // R maps station rays into world coordinates. Its row array uploaded as column-major is Rᵀ.
    gl.uniformMatrix3fv(uniforms[`local${slot}`], false, scene.rotation.flat())
  }

  function draw(from, basis, transition = null) {
    if (!from || disposed) return
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    if (!width || !height) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const pixelWidth = Math.round(width * dpr)
    const pixelHeight = Math.round(height * dpr)
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth
      canvas.height = pixelHeight
    }
    gl.viewport(0, 0, pixelWidth, pixelHeight)
    gl.uniform3fv(uniforms.forward, basis.forward)
    gl.uniform3fv(uniforms.right, basis.right)
    gl.uniform3fv(uniforms.up, basis.up)
    gl.uniform1f(uniforms.aspect, width / height)
    gl.uniform1f(uniforms.scale, basis.scale)
    bind(0, from)
    // Bind both samplers even when the stationary view only samples the first.
    bind(1, transition?.target || from)
    gl.uniform1f(uniforms.proxyRadius, transition?.radius || 0)
    if (transition) {
      gl.uniform3fv(uniforms.station0, from.position)
      gl.uniform3fv(uniforms.station1, transition.target.position)
      gl.uniform3fv(uniforms.proxyCenter, transition.center)
      gl.uniform3fv(uniforms.eye, transition.eye)
      gl.uniform1f(uniforms.blend, transition.blend)
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  function trimTextures(activeId) {
    for (const [id, texture] of textures) {
      if (textures.size <= 3) break
      if (id === activeId) continue
      gl.deleteTexture(texture)
      textures.delete(id)
    }
  }

  function dispose() {
    disposed = true
    for (const texture of textures.values()) gl.deleteTexture(texture)
    textures.clear()
    gl.deleteBuffer(buffer)
    gl.deleteProgram(program)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  return { loadTexture, draw, trimTextures, dispose }
}
