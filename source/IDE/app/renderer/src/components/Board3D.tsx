/**
 * The board mesh, drawn with three.js from a GLB the run produced (or one the
 * IDE converted from a board for a STEP tab). Same camera rules as the
 * frontend demo: every distance is derived from the model's own bounding box,
 * because KiCAD exports glTF in metres and a fixed camera parks itself inside
 * the near plane and shows a black panel.
 *
 * The file arrives over the IDE's own `pallas-file://` protocol, which only
 * serves the workspace, so three.js fetches it like any URL.
 */
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

interface Props {
  url: string
  caption?: string
}

type Load = { phase: 'loading'; pct: number } | { phase: 'ready'; parts: number } | { phase: 'error'; message: string }

export function Board3D({ url, caption }: Props) {
  const mount = useRef<HTMLDivElement>(null)
  const [load, setLoad] = useState<Load>({ phase: 'loading', pct: 0 })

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
    el.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#050810')
    const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 1000)
    const root = new THREE.Group()
    scene.add(root)
    scene.add(new THREE.AmbientLight('#61788c', 1.6))
    const key = new THREE.DirectionalLight('#f0f6ff', 2.1)
    key.position.set(60, 110, 45)
    scene.add(key)
    const rim = new THREE.DirectionalLight('#6366f1', 0.9)
    rim.position.set(-70, 34, -60)
    scene.add(rim)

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
    new GLTFLoader().load(
      url,
      (gltf) => {
        if (disposed) return
        const box = new THREE.Box3().setFromObject(gltf.scene)
        const size = box.getSize(new THREE.Vector3())
        const center = box.getCenter(new THREE.Vector3())
        gltf.scene.position.sub(center)
        root.add(gltf.scene)
        const span = Math.max(size.x, size.y, size.z) || 1
        radius = span * 2.1
        minRadius = span * 0.7
        maxRadius = span * 9
        camera.near = span / 100
        camera.far = span * 100
        camera.updateProjectionMatrix()
        let parts = 0
        gltf.scene.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) parts++
        })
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
    ;(function loop() {
      raf = requestAnimationFrame(loop)
      if (auto && !reduced) yaw += 0.0016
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
      renderer.dispose()
      if (renderer.domElement.parentNode === el) el.removeChild(renderer.domElement)
    }
  }, [url])

  return (
    <div className="pane">
      <div ref={mount} className="canvas" />
      {load.phase !== 'ready' && (
        <div className="empty veil">
          {load.phase === 'loading' ? (
            <>
              <div className="t">Loading board mesh</div>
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
          <span>{load.parts} meshes</span>
          <span>drag to orbit · scroll to zoom</span>
          {caption && <span>{caption}</span>}
        </div>
      )}
    </div>
  )
}
