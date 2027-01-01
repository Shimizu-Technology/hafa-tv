/* Bounded TV picture workloads. All geometry and pictures are synthetic. */
(function (check) {
  'use strict'

  var bit = check.bit

  function context(canvas, version) {
    var options = { alpha: false, antialias: false, depth: true }
    return version === 2 ? canvas.getContext('webgl2', options)
      : canvas.getContext('webgl', options) || canvas.getContext('experimental-webgl', options)
  }

  function shrink(task, canvas) {
    task.clean(function () { canvas.width = canvas.height = 1 })
  }

  function renderer(gl) {
    var debug = gl.getExtension('WEBGL_debug_renderer_info')
    if (!debug) return ['hidden', 'unknown']
    var name = String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)).toLowerCase()
    var known = ['swiftshader', 'llvmpipe', 'softpipe', 'software', 'warp', 'apple', 'intel', 'amd', 'nvidia',
      'mali', 'adreno', 'powervr', 'vivante', 'broadcom', 'videocore', 'qualcomm', 'arm', 'mesa']
    for (var i = 0; i < known.length; i++) {
      if (name.indexOf(known[i]) !== -1) return [known[i], i < 5 ? 'yes' : 'no']
    }
    return ['other', 'unknown']
  }

  function renderable(gl, version, half) {
    var type
    var internal = gl.RGBA
    if (version === 2) {
      gl.getExtension('EXT_color_buffer_float')
      if (half) gl.getExtension('EXT_color_buffer_half_float')
      type = half ? gl.HALF_FLOAT : gl.FLOAT
      internal = half ? gl.RGBA16F : gl.RGBA32F
    } else {
      var ext = gl.getExtension(half ? 'OES_texture_half_float' : 'OES_texture_float')
      if (!ext) return 0
      gl.getExtension(half ? 'EXT_color_buffer_half_float' : 'WEBGL_color_buffer_float')
      type = half ? ext.HALF_FLOAT_OES : gl.FLOAT
    }
    var tex = gl.createTexture()
    var fb = gl.createFramebuffer()
    try {
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, 4, 4, 0, gl.RGBA, type, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
      return bit(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE)
    } finally {
      gl.deleteFramebuffer(fb)
      gl.deleteTexture(tex)
    }
  }

  function probe(task, version) {
    var canvas = document.createElement('canvas')
    shrink(task, canvas)
    var gl = context(canvas, version)
    if (!gl) return null
    var ext = version === 1 && gl.getExtension('WEBGL_draw_buffers')
    var facts = renderer(gl).concat([
      check.whole(gl.getParameter(gl.MAX_TEXTURE_SIZE), 65536),
      version === 2 ? check.whole(gl.getParameter(gl.MAX_SAMPLES), 256) : 0,
      bit(gl.getExtension('WEBGL_compressed_texture_astc')),
      bit(gl.getExtension('WEBGL_compressed_texture_etc')),
      bit(gl.getExtension('WEBGL_compressed_texture_s3tc') || gl.getExtension('WEBKIT_WEBGL_compressed_texture_s3tc')),
      renderable(gl, version, false), renderable(gl, version, true),
      bit(version === 2 || gl.getExtension('ANGLE_instanced_arrays')),
      check.whole(version === 2 ? gl.getParameter(gl.MAX_DRAW_BUFFERS) : ext ? gl.getParameter(ext.MAX_DRAW_BUFFERS_WEBGL) : 1, 64)
    ])
    if (gl.isContextLost()) throw new Error('lost context')
    return facts
  }

  // Each tile is a tessellated moving surface. The last tile can have fewer triangles.
  function tiles(triangles) {
    var columns = 24
    var rows = Math.ceil(triangles / (2 * columns))
    var data = []
    for (var t = 0; t < triangles; t++) {
      var cell = Math.floor(t / 2)
      var x = (cell % columns) / columns
      var y = Math.floor(cell / columns) / rows
      var right = x + 1 / columns
      var top = y + 1 / rows
      if (t % 2) data.push(right, y, 0, right, top, 0, x, top, 0)
      else data.push(x, y, 0, right, y, 0, x, top, 0)
    }
    return new Float32Array(data)
  }

  // Five joined parts form the figure. Its 50 bones each transform vertices, weighted
  // along the part so adjacent bones share the bend. The torso includes the head.
  var PARTS = [
    [0, -0.05, 0, 0.58, 0.21],
    [-0.085, 0.36, -0.48, 0.10, 0.11],
    [0.085, 0.36, 0.48, 0.10, 0.11],
    [-0.09, 0.04, -0.24, -0.59, 0.14],
    [0.09, 0.04, 0.24, -0.59, 0.14]
  ]

  function figure() {
    var data = []
    var mesh = tiles(268)
    PARTS.forEach(function (part, i) {
      var dx = part[2] - part[0]
      var dy = part[3] - part[1]
      var length = Math.sqrt(dx * dx + dy * dy)
      for (var v = 0; v < mesh.length; v += 3) {
        var y = mesh[v + 1]
        var width = part[4]
        if (i === 0 && y > 0.72) width *= 0.98 * Math.sqrt(Math.max(0, 1 - Math.pow((y - 0.86) / 0.14, 2))) + 0.1
        else if (i > 0) width *= 1 - y * 0.45
        var across = (mesh[v] - 0.5) * width
        data.push(
          part[0] + dx * y + dy * across / length,
          part[1] + dy * y - dx * across / length,
          i * 10 + 9 * y
        )
      }
    })
    return new Float32Array(data)
  }

  function bones(time) {
    var matrix = new Float32Array(200)
    PARTS.forEach(function (part, p) {
      var palm = Math.sin(time * 3 + p * 2)
      for (var i = 0; i < 10; i++) {
        var at = (p * 10 + i) * 4
        var bend = (p ? 0.31 : 0.09) * palm * (1 + i / 10)
        var c = Math.cos(bend)
        var s = Math.sin(bend)
        var x = part[0]
        var y = part[1]
        matrix[at] = c
        matrix[at + 1] = s
        matrix[at + 2] = x - c * x + s * y
        matrix[at + 3] = y - s * x - c * y
      }
    })
    return matrix
  }

  function shaderSource(version, fragment, source) {
    if (version === 1) return (fragment ? 'precision mediump float;\n' : '') + source
    return '#version 300 es\n' + (fragment ? 'precision mediump float; out vec4 color;\n' : '') +
      source.replace(/\battribute\b/g, 'in').replace(/\bvarying\b/g, fragment ? 'in' : 'out')
        .replace(/\btexture2D\b/g, 'texture').replace(/\bgl_FragColor\b/g, 'color')
  }

  function program(gl, steps, own, version, vertex, fragment, uniforms) {
    var result = { id: null, u: {} }
    var shaders = []
    ;[vertex, fragment].forEach(function (source, index) {
      steps.push(function () {
        var shader = own('Shader', gl.createShader(index ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER))
        gl.shaderSource(shader, shaderSource(version, index === 1, source))
        gl.compileShader(shader)
        shaders.push(shader)
      })
    })
    steps.push(function () {
      var p = result.id = own('Program', gl.createProgram())
      shaders.forEach(function (shader) { gl.attachShader(p, shader) })
      gl.bindAttribLocation(p, 0, 'point')
      gl.linkProgram(p)
    })
    steps.push(function () {
      if (!gl.getProgramParameter(result.id, gl.LINK_STATUS)) throw new Error('link')
      uniforms.forEach(function (name) { result.u[name] = gl.getUniformLocation(result.id, name) })
    })
    return result
  }

  var TERRAIN = [
    'attribute vec3 point; uniform vec4 tile; uniform float t;',
    'varying vec3 world; varying vec3 normal;',
    'void main() {',
    '  vec2 xy = tile.xy + tile.zw * point.xy;',
    '  float phase = xy.x*12.0 + xy.y*5.0 + t*1.65;',
    '  float z = 0.22*sin(phase) + 0.17*cos(9.0*xy.y - t);',
    '  normal = normalize(vec3(-0.7*cos(phase), 0.5*sin(xy.y*9.0 - t), 1.0));',
    '  world = vec3(xy.x, xy.y + z*0.10, xy.y*0.32 + z*0.25);',
    '  gl_Position = project(world);',
    '}'
  ].join('\n')
  var SKIN = [
    'attribute vec3 point; uniform vec4 bone[50];',
    'varying vec3 world; varying vec3 normal;',
    'vec2 joint(vec2 xy, int at) {',
    '  vec4 b = bone[at];',
    '  return mat2(b.x,b.y,-b.y,b.x)*xy+b.zw;',
    '}',
    'void main() {',
    '  int at = int(floor(point.z));',
    '  vec2 xy = mix(joint(point.xy,at),joint(point.xy,(at == 49 ? at : at+1)),fract(point.z));',
    '  normal = normalize(vec3(point.x*1.5, point.y*0.8, 1.0));',
    '  world = vec3(xy.x, xy.y - 0.13, -0.45 + xy.y*0.25);',
    '  gl_Position = project(world);',
    '}'
  ].join('\n')
  var SHADOW = 'vec3 light(vec3 p) { return vec3(p.x*0.68 + p.z*0.44, p.y*0.74 - p.z*0.46, p.z*0.75); }'
  var VIEW = 'vec4 project(vec3 p) { return vec4(p, 1.0); }\n'
  var LIGHT_VIEW = SHADOW + '\nvec4 project(vec3 p) { return vec4(light(p), 1.0); }\n'
  var DEPTH = 'void main() { gl_FragColor = vec4(vec3(gl_FragCoord.z), 1.0); }'
  var LIT = [
    'varying vec3 world; varying vec3 normal; uniform vec3 tone;',
    'void main() {',
    '  float diffuse = max(0.0, dot(normalize(normal), normalize(vec3(0.3,0.5,0.8))));',
    '  vec3 c = tone * (0.38 + 0.72*diffuse*visibility(world));',
    '  gl_FragColor = vec4(mix(c,vec3(0.19,0.31,0.42),fog(world)),1.0);',
    '}'
  ].join('\n')
  var SIMPLE = 'float visibility(vec3 p) { return 1.0; } float fog(vec3 p) { return 0.0; }\n'
  var GAME = SHADOW + [
    'uniform sampler2D shadow;',
    'float visibility(vec3 p) {',
    '  vec3 q = light(p)*0.5 + 0.5;',
    '  return q.z - 0.009 > texture2D(shadow,q.xy).r ? 0.35 : 1.0;',
    '}',
    'float fog(vec3 p) { return smoothstep(-0.2,0.42,p.z)*0.60; }\n'
  ].join('\n')
  var QUAD = 'attribute vec3 point; varying vec2 uv; void main(){ uv=point.xy*0.5+0.5; gl_Position=vec4(point.xy,0.0,1.0); }'
  var BLUR = [
    'varying vec2 uv; uniform sampler2D picture; uniform vec2 stepSize; uniform float threshold;',
    'vec3 sampleGlow(vec2 at) { return max(vec3(0.0), texture2D(picture,at).rgb - threshold); }',
    'void main() {',
    '  vec3 glow = sampleGlow(uv)*0.40;',
    '  glow += (sampleGlow(uv+stepSize)+sampleGlow(uv-stepSize))*0.24;',
    '  glow += (sampleGlow(uv+stepSize*2.0)+sampleGlow(uv-stepSize*2.0))*0.06;',
    '  gl_FragColor = vec4(glow,1.0);',
    '}'
  ].join('\n')
  var COMPOSITE = [
    'varying vec2 uv; uniform sampler2D picture; uniform sampler2D glow; uniform vec2 pixel;',
    'float luma(vec3 c) { return dot(c,vec3(0.299,0.587,0.114)); }',
    'void main() {',
    '  vec3 c = texture2D(picture,uv).rgb;',
    '  if (pixel.x > 0.0) {',
    '    vec3 h = texture2D(picture,uv+vec2(pixel.x,0.0)).rgb;',
    '    vec3 v = texture2D(picture,uv+vec2(0.0,pixel.y)).rgb;',
    '    float dx = abs(luma(c)-luma(h)); float dy = abs(luma(c)-luma(v));',
    '    c = mix(c,dx>dy?h:v,0.43*smoothstep(0.06,0.23,max(dx,dy)));',
    '  }',
    '  gl_FragColor = vec4(c+0.85*texture2D(glow,uv).rgb,1.0);',
    '}'
  ].join('\n')

  function target(gl, own, w, h, depth, samples) {
    var fb = own('Framebuffer', gl.createFramebuffer())
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
    var tex
    function renderbuffer(format, attachment) {
      var buffer = own('Renderbuffer', gl.createRenderbuffer())
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer)
      if (samples) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h)
      else gl.renderbufferStorage(gl.RENDERBUFFER, format, w, h)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer)
    }
    if (samples) renderbuffer(gl.RGBA8, gl.COLOR_ATTACHMENT0)
    else {
      tex = own('Texture', gl.createTexture())
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    }
    if (depth) renderbuffer(gl.DEPTH_COMPONENT16, gl.DEPTH_ATTACHMENT)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('target')
    return { fb: fb, tex: tex, w: w, h: h }
  }

  function workload(gl, steps, own, version, width, height, kind) {
    var game = kind !== 'light'
    var effects = kind === 'bloom'
    var rows = game ? 10 : 6
    var cols = game ? 15 : 10
    var draws = rows * cols
    var each = game ? 1334 : 834
    var tileDraws = game ? draws - 1 : draws
    // Game: 148 × 1334 + 1228 terrain triangles + one 1340-triangle figure.
    var last = game ? 1228 : 794
    var terrain = program(gl, steps, own, version, VIEW + TERRAIN, (game ? GAME : SIMPLE) + LIT, ['tile', 't', 'tone', 'shadow'])
    var skin = game && program(gl, steps, own, version, VIEW + SKIN, GAME + LIT, ['bone[0]', 'tone', 'shadow'])
    var shadowTiles = game && program(gl, steps, own, version, LIGHT_VIEW + TERRAIN, DEPTH, ['tile', 't'])
    var shadowSkin = game && program(gl, steps, own, version, LIGHT_VIEW + SKIN, DEPTH, ['bone[0]'])
    var blurring = effects && program(gl, steps, own, version, QUAD, BLUR, ['picture', 'stepSize', 'threshold'])
    var merge = effects && program(gl, steps, own, version, QUAD, COMPOSITE, ['picture', 'glow', 'pixel'])
    var full = { fb: null, w: width, h: height }
    var shadow, scene, msaa, bright, blur, ground, actor, quad
    var skinVertices
    var sampleCount = 0
    var pixel = new Uint8Array(4)
    if (game) steps.push(function () { shadow = target(gl, own, 1024, 1024, true, 0) })
    if (effects) {
      steps.push(function () {
        sampleCount = version === 2 ? Math.min(gl.getParameter(gl.MAX_SAMPLES), 4) : 0
        scene = target(gl, own, width, height, !sampleCount, 0)
      })
      steps.push(function () { if (sampleCount) msaa = target(gl, own, width, height, true, sampleCount) })
      steps.push(function () { bright = target(gl, own, width / 2, height / 2, false, 0) })
      steps.push(function () { blur = target(gl, own, width / 2, height / 2, false, 0) })
    }
    function mesh(data) {
      var buffer = own('Buffer', gl.createBuffer())
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
      return buffer
    }
    steps.push(function () {
      ground = mesh(tiles(each))
      gl.enableVertexAttribArray(0)
    })
    if (game) {
      steps.push(function () {
        var data = figure()
        skinVertices = data.length / 3
        actor = mesh(data)
      })
    }
    if (effects) {
      steps.push(function () {
        quad = mesh(new Float32Array([-1,-1,0, 1,-1,0, -1,1,0, -1,1,0, 1,-1,0, 1,1,0]))
      })
    }

    function use(p, buffer) {
      gl.useProgram(p.id)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0)
    }

    function drawTo(to, depth, r, g, b) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fb)
      gl.viewport(0, 0, to.w, to.h)
      if (depth) gl.enable(gl.DEPTH_TEST)
      else gl.disable(gl.DEPTH_TEST)
      gl.clearColor(r, g, b, 1)
      gl.clear(gl.COLOR_BUFFER_BIT | (depth ? gl.DEPTH_BUFFER_BIT : 0))
    }

    function texture(at, source, location) {
      gl.activeTexture(gl.TEXTURE0 + at)
      gl.bindTexture(gl.TEXTURE_2D, source.tex)
      gl.uniform1i(location, at)
    }

    function objects(tilesProgram, skinProgram, t, pose, lit) {
      use(tilesProgram, ground)
      var u = tilesProgram.u
      if (game && lit) texture(0, shadow, u.shadow)
      gl.uniform1f(u.t, t)
      for (var i = 0; i < tileDraws; i++) {
        var col = i % cols
        var row = Math.floor(i / cols)
        gl.uniform4f(u.tile, -1 + col * 2 / cols, -1 + row * 2 / rows, 2 / cols, 2 / rows)
        if (lit) gl.uniform3f(u.tone, 0.11 + (col % 5) * 0.08, 0.48 + (row % 4) * 0.10, 0.62 + (i % 3) * 0.10)
        gl.drawArrays(gl.TRIANGLES, 0, 3 * (i === tileDraws - 1 ? last : each))
      }
      if (!game) return
      use(skinProgram, actor)
      u = skinProgram.u
      if (lit) {
        texture(0, shadow, u.shadow)
        gl.uniform3f(u.tone, 1, 0.58, 0.23)
      }
      gl.uniform4fv(u['bone[0]'], pose)
      gl.drawArrays(gl.TRIANGLES, 0, skinVertices)
    }

    function glow(to, from, dx, dy, threshold) {
      drawTo(to, false, 0, 0, 0)
      use(blurring, quad)
      texture(0, from, blurring.u.picture)
      gl.uniform2f(blurring.u.stepSize, dx, dy)
      gl.uniform1f(blurring.u.threshold, threshold)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
    }

    return {
      aa: function () { return sampleCount ? 'msaa' : 'edge' },
      draw: function (t) {
        if (gl.isContextLost()) throw new Error('context')
        var pose = game && bones(t)
        if (game) {
          gl.activeTexture(gl.TEXTURE0)
          gl.bindTexture(gl.TEXTURE_2D, null)
          drawTo(shadow, true, 1, 1, 1)
          objects(shadowTiles, shadowSkin, t, pose, false)
        }
        drawTo(msaa || scene || full, true, 0.08, 0.14, 0.22)
        objects(terrain, skin, t, pose, true)
        if (effects) {
          if (msaa) {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, msaa.fb)
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, scene.fb)
            gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
          }
          glow(bright, scene, 2 / width, 0, 0.44)
          glow(blur, bright, 0, 2 / height, 0)
          drawTo(full, false, 0, 0, 0)
          use(merge, quad)
          texture(0, scene, merge.u.picture)
          texture(1, blur, merge.u.glow)
          gl.uniform2f(merge.u.pixel, sampleCount ? 0 : 1 / width, 1 / height)
          gl.drawArrays(gl.TRIANGLES, 0, 6)
        }
        gl.readPixels(width >> 1, height >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
        if (gl.getError() !== gl.NO_ERROR) throw new Error('draw')
      }
    }
  }

  function scene(task, height, kind) {
    var canvas = document.createElement('canvas')
    var width = height * 16 / 9
    canvas.width = width
    canvas.height = height
    var start = performance.now()
    var threw = false
    function tryContext(version) {
      try { return context(canvas, version) } catch (_) { threw = true; return null }
    }
    var gl = tryContext(2)
    var version = gl ? 2 : 1
    if (!gl) gl = tryContext(1)
    if (!gl) {
      shrink(task, canvas)
      if (threw) throw new Error('context')
      return null
    }
    var steps = []
    var owned = []
    function own(type, object) {
      owned.push([type, object])
      return object
    }
    task.clean(function () {
      gl.useProgram(null)
      owned.reverse().forEach(function (item) { gl['delete' + item[0]](item[1]) })
    })
    shrink(task, canvas)
    if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) throw new Error('buffer size')
    var elapsed = performance.now() - start
    if (elapsed > 1500) throw check.slow('setup', elapsed)
    var picture = workload(gl, steps, own, version, width, height, kind)
    return new Promise(function (resolve, reject) {
      var id
      task.clean(function () { clearTimeout(id) })
      function prepare(index) {
        if (task.stopped()) return
        if (index === steps.length) return resolve()
        try {
          var start = performance.now()
          steps[index]()
          var ms = performance.now() - start
          if (ms > 1500) throw check.slow('setup', ms)
          if (gl.isContextLost()) throw new Error('lost context')
        } catch (error) {
          reject(error)
          return
        }
        id = setTimeout(function () { prepare(index + 1) }, 0)
      }
      id = setTimeout(function () { prepare(0) }, 0)
    }).then(function () {
      task.show(canvas)
      return check.frames(task, picture.draw, true)
    }).then(function (numbers) {
      return numbers.concat(version, kind === 'bloom' ? [picture.aa()] : [])
    })
  }

  function canvas(task) {
    var canvas = document.createElement('canvas')
    var image = document.createElement('canvas')
    shrink(task, canvas)
    shrink(task, image)
    canvas.width = image.width = 1920
    canvas.height = image.height = 1080
    var g = canvas.getContext('2d')
    var source = image.getContext('2d')
    if (!g || !source) return null
    var sky = source.createLinearGradient(0, 0, 1800, 1080)
    sky.addColorStop(0, '#132936')
    sky.addColorStop(1, '#235f76')
    source.fillStyle = sky
    source.fillRect(0, 0, image.width, image.height)
    task.show(canvas)
    var colors = ['#dca75c', '#89d7cb', '#609ac4']
    return check.frames(task, function (time) {
      g.drawImage(image, 0, 0)
      for (var c = 0; c < colors.length; c++) {
        g.fillStyle = colors[c]
        for (var i = 0; i < 500; i++) {
          var x = ((i * 83 + time * (20 + c * 12)) % 1920)
          var y = (i * 97 + c * 51) % 1080 + 8 * Math.sin(time * 2 + i)
          g.fillRect(x, y, 7 + i % 18, 4 + i % 11)
        }
      }
    })
  }

  check.graphics = { probe: probe, scene: scene, canvas: canvas }
}(window.HafaTvCheck))
