// Made people in a made living room, for the sample film and for looking at the painter: nobody in it is anybody. They stand in for what a phone's
// camera sees, so the real camera page, the real body model and everything after it have something to look at. README.md beside this file says where
// the figures (Microsoft Rocketbox, MIT) and the room (Poly Haven, CC0) come from. None of that is in Git.
import * as THREE from 'three'
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import { GroundedSkybox } from 'three/addons/objects/GroundedSkybox.js'

const turn = Math.PI / 180
const smooth = x => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t) }
// Arms: [upper arm, forearm] for the picture's left and right side, in degrees up from straight out. `lean`: to the right, `legs`: apart, `in`: how far before the body the hands are.
export const POSES = {
  stand: { left: [-74, -80], right: [-74, -80], lean: 0, legs: 3 },
  up: { left: [66, 82], right: [66, 82], lean: 0, legs: 7 },
  wide: { left: [2, 2], right: [2, 2], lean: 0, legs: 6 },
  leftUp: { left: [64, 82], right: [1, 2], lean: 0, legs: 6 },
  rightUp: { left: [1, 2], right: [64, 82], lean: 0, legs: 6 },
  slideRight: { left: [-40, -44], right: [40, 44], lean: 0, legs: 6 },
  slideLeft: { left: [40, 44], right: [-40, -44], lean: 0, legs: 6 },
  discoRight: { left: [-40, -44], right: [64, 82], lean: 0, legs: 6 },
  discoLeft: { left: [64, 82], right: [-40, -44], lean: 0, legs: 6 },
  strong: { left: [3, 88], right: [3, 88], lean: 0, legs: 8 },
  star: { left: [36, 38], right: [36, 38], lean: 0, legs: 20 },
  leanLeft: { left: [16, 18], right: [-76, -80], lean: -37, legs: 9 },
  leanRight: { left: [-76, -80], right: [16, 18], lean: 37, legs: 9 },
  cheer: { left: [50, 96], right: [50, 96], lean: 0, legs: 6 },
  hips: { left: [-48, -128], right: [-48, -128], lean: 0, legs: 7 },
  wave: { left: [-74, -80], right: [20, 92], lean: 3, legs: 4 },
  clap: { left: [-38, 150], right: [-38, 150], lean: 0, legs: 5 },
}
const mixPose = (a, b, t) => ({ left: a.left.map((n, i) => n + (b.left[i] - n) * t), right: a.right.map((n, i) => n + (b.right[i] - n) * t), lean: a.lean + (b.lean - a.lean) * t, legs: a.legs + (b.legs - a.legs) * t })

// plan: [[ms from, name], ...]. It takes `quick` ms from one to the next, each arm a little in its own time.
export function poseAt(plan, ms, quick = 520) {
  let pose = POSES[plan[0][1]]
  for (const [from, name, time = quick] of plan) {
    if (ms <= from) break
    const t = (ms - from) / time, next = POSES[name], a = mixPose(pose, next, smooth(t)), b = mixPose(pose, next, smooth(t * 0.92 - 0.06 + Math.min(0.14, t * 0.14)))
    pose = { left: a.left, right: b.right, lean: b.lean, legs: a.legs }
  }
  return pose
}

export async function createPeople(canvas, { who, width = 1280, height = 960, base = '/assets/', yaw = 90, home = 'lythwood_lounge', eye = 1.5 }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  renderer.setSize(width, height, false)
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(52, width / height, 0.1, 200)
  camera.position.set(0, 1.02, 0); camera.rotation.x = 0.015; camera.updateMatrixWorld()
  const textures = new THREE.TextureLoader(), load = async (path, colour = false) => { const map = await textures.loadAsync(base + path); if (colour) map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8; return map }
  const [room, sky] = await Promise.all([load(`hdri/${home}.jpg`, true), new HDRLoader().loadAsync(`${base}hdri/${home}.hdr`)])
  sky.mapping = THREE.EquirectangularReflectionMapping
  scene.environment = sky; scene.environmentIntensity = 0.85
  scene.environmentRotation.y = yaw * turn
  // The photo of the room, with its floor laid flat, so that whoever stands there stands on it. Without the film curve, or it would be painted twice.
  const ball = new GroundedSkybox(room, eye, 9)
  ball.material.toneMapped = false; ball.position.y = eye - 0.01; ball.rotation.y = yaw * turn; scene.add(ball)
  const sun = new THREE.DirectionalLight('#fff3dd', 1.5); sun.position.set(-2.2, 3.4, 0.6); sun.target.position.set(0, 0.8, -3); sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 9; sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.02
  Object.assign(sun.shadow.camera, { left: -2.5, right: 2.5, top: 2.5, bottom: -2.5, near: 0.5, far: 9 })
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.ShadowMaterial({ opacity: 0.34 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true
  scene.add(sun, sun.target, floor)

  const loader = new FBXLoader()
  const blob = (() => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'), f = g.createRadialGradient(64, 64, 4, 64, 64, 62); f.addColorStop(0, 'rgba(20,10,5,.62)'); f.addColorStop(1, 'rgba(20,10,5,0)'); g.fillStyle = f; g.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(c) })()
  const people = await Promise.all(who.map(async ({ name, code, x = 0, z = -3, tall = 1.7, facing = 0 }) => {
    const body = await loader.loadAsync(`${base}figures/${name}/${name}.fbx`)
    const maps = {}
    for (const part of ['body', 'head']) maps[part] = { map: await load(`figures/${name}/${code}_${part}_color.jpg`, true), normalMap: await load(`figures/${name}/${code}_${part}_normal.jpg`) }
    const hair = await load(`figures/${name}/${code}_opacity_color.png`, true).catch(() => null)
    const bones = {}
    body.traverse(one => {
      if (one.isBone) bones[one.name.replace(/^Bip\d+_?/, '').replace(/[ _]/g, '')] ??= one
      if (!one.isMesh) return
      one.castShadow = one.receiveShadow = true; one.frustumCulled = false
      const made = old => {
        const kind = /opacity/i.test(old.name) ? 'hair' : /head/i.test(old.name) ? 'head' : 'body'
        return kind === 'hair' ? new THREE.MeshStandardMaterial({ map: hair, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.7 }) : new THREE.MeshStandardMaterial({ ...maps[kind], roughness: kind === 'head' ? 0.62 : 0.86, metalness: 0 })
      }
      one.material = Array.isArray(one.material) ? one.material.map(made) : made(one.material)
    })
    const size = new THREE.Box3().setFromObject(body), scale = tall / (size.max.y - size.min.y)
    const place = new THREE.Group(); body.scale.multiplyScalar(scale); body.position.y = -size.min.y * scale
    place.add(body); place.position.set(x, 0, z); place.rotation.y = facing * turn; scene.add(place)
    const under = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.62), new THREE.MeshBasicMaterial({ map: blob, transparent: true, depthWrite: false })); under.rotation.x = -Math.PI / 2; under.position.set(0, 0.004, 0); place.add(under)
    const rest = new Map(Object.values(bones).map(bone => [bone, [bone.quaternion.clone(), bone.position.clone()]]))
    return { place, body, bones, rest, scale, x, z }
  }))

  const v = new THREE.Vector3(), w = new THREE.Vector3(), q = new THREE.Quaternion(), p = new THREE.Quaternion()
  // Turns a bone so that the next one lies in this direction of the room, wherever its own axes point.
  function aim(bone, next, way) {
    bone.updateWorldMatrix(true, true)
    bone.getWorldPosition(v); next.getWorldPosition(w); w.sub(v).normalize()
    q.setFromUnitVectors(w, way.clone().normalize())
    bone.parent.getWorldQuaternion(p)
    bone.quaternion.premultiply(p.clone().invert().multiply(q).multiply(p))
    bone.updateWorldMatrix(false, true)
  }
  function spin(bone, axis, angle) {
    bone.updateWorldMatrix(true, false); bone.parent.getWorldQuaternion(p); q.setFromAxisAngle(axis, angle)
    bone.quaternion.premultiply(p.clone().invert().multiply(q).multiply(p)); bone.updateWorldMatrix(false, true)
  }
  const Z = new THREE.Vector3(0, 0, 1), X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0)

  // `side` -1 is the left of the picture: a person who looks at the camera has the right arm there.
  function pose(i, { left, right, lean, legs, dx = 0, hop = 0, nod = 0, look = 0 }, ms = 0) {
    const one = people[i], { bones, rest, place } = one, breath = Math.sin(ms / 900 + i * 2)
    for (const [bone, [rotation, position]] of rest) { bone.quaternion.copy(rotation); bone.position.copy(position) }
    place.position.set(one.x + dx, hop, one.z)
    place.updateMatrixWorld(true)
    const sway = 0.9 * Math.sin(ms / 1300 + i * 1.7) + 0.5 * Math.sin(ms / 530 + i)
    for (const name of ['Spine', 'Spine1', 'Spine2']) if (bones[name]) spin(bones[name], Z, -(lean + sway) * turn / 3)
    if (bones.Head) { spin(bones.Head, Z, lean * 0.45 * turn); spin(bones.Head, X, (nod + breath * 0.8) * turn); spin(bones.Head, Y, (look + 2.5 * Math.sin(ms / 1900 + i)) * turn) }
    const sides = [[-1, 'R', left], [1, 'L', right]]
    for (const [side, letter, [upper, fore]] of sides) {
      const way = (angle, front) => { const a = angle * turn, tilt = lean * turn, c = Math.cos(a) * side, s = Math.sin(a); return new THREE.Vector3(c * Math.cos(tilt * 0.0) , s, front) }
      const tremble = 1.1 * Math.sin(ms / 410 + side + i)
      aim(bones[letter + 'UpperArm'], bones[letter + 'Forearm'], way(upper + breath * 0.8, 0.10))
      aim(bones[letter + 'Forearm'], bones[letter + 'Hand'], way(fore + tremble, 0.16))
      aim(bones[letter + 'Thigh'], bones[letter + 'Calf'], new THREE.Vector3(Math.tan(legs * turn) * side, -1, 0.02))
      aim(bones[letter + 'Calf'], bones[letter + 'Foot'], new THREE.Vector3(Math.tan(legs * turn) * side, -1, -0.03))
      if (bones[letter + 'Toe0']) aim(bones[letter + 'Foot'], bones[letter + 'Toe0'], new THREE.Vector3(0.35 * side, -0.55, 1))
    }
    // The feet stay on the floor.
    bones.LFoot.getWorldPosition(v); bones.RFoot.getWorldPosition(w)
    place.position.y = hop + 0.085 * (one.scale ? 1 : 1) - Math.min(v.y, w.y)
  }
  // The 13 joints as a camera page would send them: 26 numbers in % of the picture, x as in a mirror. Only for looking at the painter; the film asks the real model.
  const JOINTS = ['Head', 'LUpperArm', 'RUpperArm', 'LForearm', 'RForearm', 'LHand', 'RHand', 'LThigh', 'RThigh', 'LCalf', 'RCalf', 'LFoot', 'RFoot']
  function joints(i) {
    return JOINTS.flatMap((name, k) => {
      people[i].bones[name].getWorldPosition(v)
      if (!k) { v.y += 0.07; v.z += 0.10 }
      v.project(camera)
      const x = 50 - v.x * 50, y = 50 - v.y * 50
      return x < 0 || x > 100 || y < 0 || y > 100 ? [-1, -1] : [x, y]
    })
  }
  function turnRoom(to) { ball.rotation.y = scene.environmentRotation.y = to * turn }
  return { joints, turnRoom, renderer, scene, camera, people, pose, sun, draw() { renderer.render(scene, camera) } }
}
