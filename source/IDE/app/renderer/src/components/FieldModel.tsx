/**
 * The field model viewer (phase 4′′): a result's surface from the GLB the
 * Elmer server wrote, coloured by any of the fields it carries and deformed
 * by its morph target (the displacement, or an eigenmode) at a chosen scale,
 * with a mode animated as a slow oscillation.
 *
 * The GLB holds the fields as custom vertex attributes (`_F0`, `_F1`, ...,
 * which three.js keeps as `_f0`, `_f1`) and the shapes as morph targets, so
 * switching field or scale touches the geometry's colour buffer and the mesh's
 * morph influences, never the file. Same camera rules as Board3D: every
 * distance comes from the model's own bounding box.
 *
 * Nothing here is computed from the physics: a colour is a field value on the
 * report's scale, a deformation is the solver's displacement times the scale.
 */
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { FieldModelField } from '../../../../mcp-servers/elmer/types'

interface Props {
  url: string
  fields: FieldModelField[]
  /** Which field colours the surface (an id from `fields`). */
  fieldId: string
  /** Which morph target deforms it (its index), or null for the undeformed shape. */
  morph: number | null
  /** The morph's influence: a deformation scale for a displacement, an amplitude for a mode. */
  scale: number
  /** Oscillate the morph's influence between -scale and +scale (a mode animation). */
  animate: boolean
  /**
   * Show the model's `cut` mesh (the volume sliced on this plane, written by the server) and
   * clip the surface on the plane's positive side so the inside shows; null or `on` false
   * shows the whole surface and hides the cut.
   */
  cut?: { axis: 'x' | 'y' | 'z'; at_mm: number; on: boolean } | null
  caption?: string
}

/** The mesh's (x, y, z) sits in the viewer as (x, z, -y): the axis and sign of each mesh direction in viewer coordinates. */
const VIEWER_AXIS: Record<'x' | 'y' | 'z', { axis: 'x' | 'y' | 'z'; sign: 1 | -1 }> = { x: { axis: 'x', sign: 1 }, y: { axis: 'z', sign: -1 }, z: { axis: 'y', sign: 1 } }

type Load = { phase: 'loading'; pct: number } | { phase: 'ready'; parts: number } | { phase: 'error'; message: string }

/** The same stops the server coloured the first field with (blue, teal, yellow, orange, red). */
const STOPS: [number, [number, number, number]][] = [
  [0, [38, 70, 160]],
  [0.25, [40, 140, 190]],
  [0.5, [230, 200, 60]],
  [0.75, [235, 120, 40]],
  [1, [190, 30, 30]],
]

function colourOf(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0))
  for (let i = 1; i < STOPS.length; i++) {
    if (x <= STOPS[i][0]) {
      const [a, ca] = STOPS[i - 1]
      const [b, cb] = STOPS[i]
      const f = (x - a) / (b - a)
      return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f]
    }
  }
  return STOPS[STOPS.length - 1][1]
}

export const FIELD_SCALE_CSS = 'linear-gradient(to right, rgb(38,70,160), rgb(40,140,190), rgb(230,200,60), rgb(235,120,40), rgb(190,30,30))'

export function FieldModel({ url, fields, fieldId, morph, scale, animate, cut = null, caption }: Props) {
  const mount = useRef<HTMLDivElement>(null)
  const [load, setLoad] = useState<Load>({ phase: 'loading', pct: 0 })
  const meshes = useRef<THREE.Mesh[]>([])
  /** Where the loaded scene was re-centred, so a plane given in model coordinates lands in the right place. */
  const centre = useRef(new THREE.Vector3())
  const view = useRef({ fieldId, morph, scale, animate, fields, cut })
  view.current = { fieldId, morph, scale, animate, fields, cut }

  // Show or hide the cut mesh, and clip the surface on the cut's positive side.
  const applyCut = () => {
    const c = view.current.cut
    for (const m of meshes.current) {
      const isCut = m.name === 'cut'
      const mat = m.material as THREE.MeshBasicMaterial
      if (isCut) {
        m.visible = Boolean(c?.on)
        mat.clippingPlanes = []
      } else if (c?.on) {
        const { axis, sign } = VIEWER_AXIS[c.axis]
        // The model coordinate along the cut's axis is sign × (world + centre); its positive side is dropped.
        const normal = new THREE.Vector3()
        normal[axis] = -sign
        mat.clippingPlanes = [new THREE.Plane(normal, c.at_mm - sign * centre.current[axis])]
      } else {
        mat.clippingPlanes = []
      }
      mat.needsUpdate = true
    }
  }

  // Colour every mesh by the chosen field, on the report's range for it.
  const recolour = () => {
    const { fieldId: id, fields: fl } = view.current
    const k = fl.findIndex((f) => f.id === id)
    const f = fl[k]
    for (const m of meshes.current) {
      const g = m.geometry
      const attr = (g.getAttribute(`_f${k}`) ?? g.getAttribute(`_F${k}`)) as THREE.BufferAttribute | undefined
      const col = g.getAttribute('color') as THREE.BufferAttribute | undefined
      if (!attr || !col || !f) continue
      const span = f.max - f.min || 1
      for (let i = 0; i < attr.count; i++) {
        const c = colourOf((attr.getX(i) - f.min) / span)
        col.setXYZ(i, c[0] / 255, c[1] / 255, c[2] / 255)
      }
      col.needsUpdate = true
    }
  }

  useEffect(() => {
    const el = mount.current
    if (!el) return
    setLoad({ phase: 'loading', pct: 0 })
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    } catch {
      setLoad({ phase: 'error', message: 'WebGL is not available in this window.' })
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.localClippingEnabled = true
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#050810')
    const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 1000)
    const root = new THREE.Group()
    scene.add(root)
    scene.add(new THREE.AmbientLight('#ffffff', 1))
    let radius = 1
    let minRadius = 0.1
    let maxRadius = 10
    let yaw = -0.6
    let pitch = 0.72
    let auto = true
    let dragging = false
    let px = 0
    let py = 0
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const cv = renderer.domElement
    cv.style.touchAction = 'none'
    const onDown = (e: PointerEvent) => {
      dragging = true
      auto = false
      px = e.clientX
      py = e.clientY
      cv.setPointerCapture(e.pointerId)
    }
    const onMove = (e: PointerEvent) => {
      if (!dragging) return
      yaw += (e.clientX - px) * 0.008
      pitch = Math.max(0.1, Math.min(1.45, pitch + (e.clientY - py) * 0.006))
      px = e.clientX
      py = e.clientY
    }
    const onUp = () => {
      dragging = false
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      radius = Math.max(minRadius, Math.min(maxRadius, radius * (1 + Math.sign(e.deltaY) * 0.09)))
    }
    cv.addEventListener('pointerdown', onDown)
    cv.addEventListener('pointermove', onMove)
    cv.addEventListener('pointerup', onUp)
    cv.addEventListener('pointercancel', onUp)
    cv.addEventListener('pointerleave', onUp)
    cv.addEventListener('wheel', onWheel, { passive: false })
    let disposed = false
    meshes.current = []
    new GLTFLoader().load(
      url,
      (gltf) => {
        if (disposed) return
        const box = new THREE.Box3().setFromObject(gltf.scene)
        const size = box.getSize(new THREE.Vector3())
        const center = box.getCenter(new THREE.Vector3())
        gltf.scene.position.sub(center)
        centre.current.copy(center)
        root.add(gltf.scene)
        const span = Math.max(size.x, size.y, size.z) || 1
        radius = span * 2.1
        minRadius = span * 0.5
        maxRadius = span * 9
        camera.near = span / 100
        camera.far = span * 100
        camera.updateProjectionMatrix()
        let parts = 0
        gltf.scene.traverse((o) => {
          const m = o as THREE.Mesh
          if (m.isMesh) {
            parts++
            meshes.current.push(m)
            // Vertex colours and morph targets on an unlit material; the loader made one from KHR_materials_unlit.
            // Each mesh gets its own copy, so clipping the surface leaves the cut mesh whole.
            const mat = (m.material as THREE.MeshBasicMaterial).clone()
            m.material = mat
            mat.vertexColors = true
            mat.side = THREE.DoubleSide
            mat.needsUpdate = true
            if (m.morphTargetInfluences) m.morphTargetInfluences.fill(0)
          }
        })
        recolour()
        applyCut()
        setLoad({ phase: 'ready', parts })
      },
      (ev) => {
        if (disposed || !ev.total) return
        setLoad({ phase: 'loading', pct: Math.round((ev.loaded / ev.total) * 100) })
      },
      (err) => {
        if (disposed) return
        setLoad({ phase: 'error', message: `Could not load the model: ${err instanceof Error ? err.message : String(err)}` })
      },
    )
    function resize() {
      const w = el!.clientWidth
      const h = el!.clientHeight
      if (!w || !h) return
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    resize()
    let raf = 0
    const t0 = performance.now()
    ;(function loop() {
      raf = requestAnimationFrame(loop)
      if (auto && !reduced) yaw += 0.0016
      const { morph: mi, scale: sc, animate: an } = view.current
      const w = an && !reduced ? sc * Math.sin(((performance.now() - t0) / 1000) * Math.PI) : sc
      for (const m of meshes.current) {
        const inf = m.morphTargetInfluences
        if (!inf) continue
        for (let k = 0; k < inf.length; k++) inf[k] = mi === k ? w : 0
      }
      camera.position.set(Math.sin(yaw) * Math.cos(pitch) * radius, Math.sin(pitch) * radius, Math.cos(yaw) * Math.cos(pitch) * radius)
      camera.lookAt(0, 0, 0)
      renderer.render(scene, camera)
    })()
    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect()
      cv.removeEventListener('pointerdown', onDown)
      cv.removeEventListener('pointermove', onMove)
      cv.removeEventListener('pointerup', onUp)
      cv.removeEventListener('pointercancel', onUp)
      cv.removeEventListener('pointerleave', onUp)
      cv.removeEventListener('wheel', onWheel)
      root.traverse((o) => {
        const m = o as THREE.Mesh
        if (m.isMesh) {
          m.geometry?.dispose()
          const mat = m.material
          if (Array.isArray(mat)) mat.forEach((x) => x.dispose())
          else mat?.dispose()
        }
      })
      meshes.current = []
      renderer.dispose()
      if (renderer.domElement.parentNode === el) el.removeChild(renderer.domElement)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  useEffect(() => {
    recolour()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldId, fields])

  useEffect(() => {
    applyCut()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cut?.on, cut?.axis, cut?.at_mm])

  return (
    // Fills the wrapper the view gives it: as a plain block its flex height collapsed to nothing, so the canvas had no size
    // and the readout sat on the tab row (seen in the flow and coupled views on 2026-10-12).
    <div className="pane" style={{ position: 'absolute', inset: 0 }}>
      <div ref={mount} className="canvas" />
      {load.phase !== 'ready' && (
        <div className="empty veil">
          {load.phase === 'loading' ? (
            <>
              <div className="t">Loading the field model</div>
              <div className="progress" style={{ width: 'min(280px, 80%)' }}>
                <i style={{ width: `${load.pct}%` }} />
              </div>
            </>
          ) : (
            <div className="t">{load.message}</div>
          )}
        </div>
      )}
      {load.phase === 'ready' && (
        <div className="readout">
          <span>drag to orbit · scroll to zoom</span>
          {caption && <span>{caption}</span>}
        </div>
      )}
    </div>
  )
}
