/* One dynamic colour batch per viewport. No extensions are needed. */
(function (root) {
  'use strict'
  var VERTEX = [
    'attribute vec3 point; attribute vec4 tint;',
    'uniform vec3 eye; uniform vec3 right; uniform vec3 up; uniform vec3 forward;',
    'uniform vec2 lens; varying mediump vec4 color; varying mediump float depth;',
    'void main(){ vec3 p=point-eye; float z=dot(p,forward); depth=z; color=tint;',
    'gl_Position=vec4(dot(p,right)*lens.x,dot(p,up)*lens.y,z*1.006-0.46,z); }'
  ].join('\n')
  var FRAGMENT = [
    'precision mediump float; uniform vec3 sky; uniform vec2 mist; uniform vec2 lantern;',
    'varying mediump vec4 color; varying mediump float depth;',
    'void main(){ if(color.a<1.0 && color.a<=fract(dot(mod(floor(gl_FragCoord.xy),4.0),vec2(0.3125,0.25)))) discard; float haze=smoothstep(mist.x,mist.y,depth); vec3 lit=color.rgb*(1.0-lantern.y)+vec3(0.13,0.07,0.015)*lantern.x; gl_FragColor=vec4(mix(lit,sky,haze),1.0); }'
  ].join('\n')
  var CORNERS = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]]
  var FACES = [[0,3,2,1],[4,5,6,7],[4,7,3,0],[1,2,6,5],[3,7,6,2],[4,0,1,5]]
  var SHADE = [0.72, 0.82, 0.69, 0.91, 1.1, 0.54]
  var QUAD = [0,1,2,0,2,3]
  var TAU = Math.PI * 2

  function shader(gl, type, text) {
    var stage = gl.createShader(type)
    gl.shaderSource(stage, text)
    gl.compileShader(stage)
    if (!gl.getShaderParameter(stage, gl.COMPILE_STATUS)) {
      gl.deleteShader(stage)
      return null
    }
    return stage
  }

  function program(gl, two) {
    var vertexText = two ? '#version 300 es\n' + VERTEX.replace(/attribute/g, 'in').replace(/varying/g, 'out') : VERTEX
    var fragmentText = two ? '#version 300 es\n' + FRAGMENT.replace(/varying/g, 'in')
      .replace('precision mediump float;', 'precision mediump float; out vec4 pixel;').replace('gl_FragColor', 'pixel') : FRAGMENT
    var vertex = shader(gl, gl.VERTEX_SHADER, vertexText)
    var fragment = shader(gl, gl.FRAGMENT_SHADER, fragmentText)
    if (!vertex || !fragment) return null
    var pipeline = gl.createProgram()
    gl.attachShader(pipeline, vertex)
    gl.attachShader(pipeline, fragment)
    gl.linkProgram(pipeline)
    gl.deleteShader(vertex)
    gl.deleteShader(fragment)
    if (gl.getProgramParameter(pipeline, gl.LINK_STATUS)) return pipeline
    gl.deleteProgram(pipeline)
    return null
  }

  function ballMesh(rings, wedges) {
    var vertices = []
    function point(y, x) {
      var rise = Math.sin(y * Math.PI / rings - Math.PI / 2)
      var r = Math.sqrt(Math.max(0, 1 - rise * rise))
      return [Math.cos(x * TAU / wedges) * r, rise, Math.sin(x * TAU / wedges) * r]
    }
    for (var y = 0; y < rings; y++) {
      for (var x = 0; x < wedges; x++) {
        var face = [point(y, x), point(y, x + 1), point(y + 1, x + 1), point(y + 1, x)]
        var light = 0.82 + 0.25 * face[1][1] + 0.19 * face[2][0] - 0.15 * face[0][2]
        for (var i = 0; i < QUAD.length; i++) {
          var p = face[QUAD[i]]
          vertices.push(p[0], p[1], p[2], light)
        }
      }
    }
    return vertices
  }

  function create(canvas, quality) {
    var options = { alpha: false, depth: true, antialias: quality.aa, powerPreference: 'high-performance' }
    var gl = quality.webgl2 && canvas.getContext('webgl2', options)
    var two = Boolean(gl)
    if (!gl) gl = canvas.getContext('webgl', options)
    if (!gl) gl = canvas.getContext('experimental-webgl', { alpha: false, depth: true, antialias: quality.aa })
    if (!gl) return null
    var pipeline = program(gl, two)
    if (!pipeline) return null
    var buffer = gl.createBuffer()
    var point = gl.getAttribLocation(pipeline, 'point')
    var tint = gl.getAttribLocation(pipeline, 'tint')
    var eye = gl.getUniformLocation(pipeline, 'eye')
    var right = gl.getUniformLocation(pipeline, 'right')
    var up = gl.getUniformLocation(pipeline, 'up')
    var forward = gl.getUniformLocation(pipeline, 'forward')
    var lens = gl.getUniformLocation(pipeline, 'lens')
    var sky = gl.getUniformLocation(pipeline, 'sky')
    var mist = gl.getUniformLocation(pipeline, 'mist')
    var lantern = gl.getUniformLocation(pipeline, 'lantern')
    var data = new Float32Array(7 * 32000)
    var ball = ballMesh(quality.rings, quality.wedges)
    var visibility = 1, count = 0, draws = 0, triangles = 0
    gl.useProgram(pipeline)
    gl.enable(gl.DEPTH_TEST)
    gl.enable(gl.SCISSOR_TEST)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.enableVertexAttribArray(point)
    gl.enableVertexAttribArray(tint)
    gl.vertexAttribPointer(point, 3, gl.FLOAT, false, 28, 0)
    gl.vertexAttribPointer(tint, 4, gl.FLOAT, false, 28, 12)

    function add(x, y, z, color, shade) {
      if (count + 7 > data.length) return
      data[count++] = x; data[count++] = y; data[count++] = z
      data[count++] = color[0] * shade; data[count++] = color[1] * shade; data[count++] = color[2] * shade; data[count++] = visibility
    }

    function box(x, y, z, sx, sy, sz, color, yaw, roll, pitch) {
      var cos = yaw ? Math.cos(yaw) : 1, sin = yaw ? Math.sin(yaw) : 0
      var cs = roll ? Math.cos(roll) : 1, sn = roll ? Math.sin(roll) : 0
      var cp = pitch ? Math.cos(pitch) : 1, sp = pitch ? Math.sin(pitch) : 0
      for (var f = 0; f < FACES.length; f++) {
        var face = FACES[f]
        for (var i = 0; i < QUAD.length; i++) {
          var p = CORNERS[face[QUAD[i]]]
          var px = p[0] * sx, py = p[1] * sy, pz = p[2] * sz
          var lifted = py * cp - pz * sp, depth = py * sp + pz * cp
          var rx = px * cs - lifted * sn
          add(x + rx * cos + depth * sin, y + px * sn + lifted * cs, z - rx * sin + depth * cos, color, SHADE[f])
        }
      }
    }

    function oval(x, y, z, sx, sy, sz, color, yaw) {
      var cos = yaw ? Math.cos(yaw) : 1, sin = yaw ? Math.sin(yaw) : 0
      for (var i = 0; i < ball.length; i += 4) {
        var px = ball[i] * sx, pz = ball[i + 2] * sz
        add(x + px * cos + pz * sin, y + ball[i + 1] * sy, z - px * sin + pz * cos, color, ball[i + 3])
      }
    }

    function start(x, width, camera, color, warm, dim) {
      count = 0
      gl.uniform2f(lantern, warm || 0, dim || 0)
      var h = canvas.height, sy = 1 / Math.tan(camera.fov / 2)
      var cy = Math.cos(camera.yaw), syaw = Math.sin(camera.yaw)
      var cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch)
      gl.scissor(x, 0, width, h)
      gl.viewport(x, 0, width, h)
      gl.clearColor(color[0], color[1], color[2], 1)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.uniform3f(eye, camera.x, camera.y, camera.z)
      var cr = Math.cos(camera.roll || 0), sr = Math.sin(camera.roll || 0)
      gl.uniform3f(right, cy * cr + syaw * sp * sr, cp * sr, -syaw * cr + cy * sp * sr)
      gl.uniform3f(up, syaw * sp * cr - cy * sr, cp * cr, cy * sp * cr + syaw * sr)
      gl.uniform3f(forward, syaw * cp, -sp, cy * cp)
      gl.uniform2f(lens, sy * h / width, sy)
      gl.uniform3fv(sky, color)
      gl.uniform2f(mist, quality.fog ? 29 : 85, quality.fog ? 120 : 148)
    }

    return {
      start: start, box: box, oval: oval, visibility: function (value) { visibility = value },
      triangle: function (a, b, c, color) {
        add(a[0], a[1], a[2], color, 1)
        add(b[0], b[1], b[2], color, 1)
        add(c[0], c[1], c[2], color, 1)
      },
      draw: function () {
        gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count), gl.STREAM_DRAW)
        gl.drawArrays(gl.TRIANGLES, 0, count / 7)
        draws += 1; triangles += count / 21
      },
      stats: function () { return [draws, triangles] },
      reset: function () { draws = triangles = 0 },
      close: function () { gl.deleteBuffer(buffer); gl.deleteProgram(pipeline) }
    }
  }

  root.HafaLanternMesh = { create: create }
}(typeof window !== 'undefined' ? window : this))
