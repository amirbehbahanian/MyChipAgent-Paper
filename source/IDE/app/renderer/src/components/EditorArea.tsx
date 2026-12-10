/**
 * The editor: a tab strip and the open document. Text and images, PDFs in the
 * browser's own viewer, GLB meshes through three.js, and STEP shown as a
 * converted view of the board beside it (phase 1).
 */
import type { FilePreview } from '../../../preload/api'
import { fmtSize } from './SideBar'
import { CadView, ImageView, ModelView, PdfView } from './Viewers'
import { CoupledView } from './CoupledView'
import { FieldView } from './FieldView'
import { FlowView } from './FlowView'
import { RawView } from './RawView'
import { SparamView } from './SparamView'
import { StructuralView } from './StructuralView'
import { ThermalView } from './ThermalView'
import { Thermal3dView } from './Thermal3dView'
import { WaveformView } from './WaveformView'
import { Close, Cube, Doc, ElmerMark, Image, NgspiceMark, OpenemsMark } from './icons'

const IMG_RE = /\.(png|jpe?g|gif|webp|svg)$/i
const MESH_RE = /\.(glb|gltf|step|stp)$/i
const RAW_RE = /\.raw$/i
const THERMAL_RE = /\.(thermal|thermal3d|structural|flow|coupled|raw)\.json$/i
const SPARAM_RE = /\.(sparams|field)\.json$/i

export interface EditorTab {
  id: string
  path: string
  title: string
}

interface Props {
  tabs: EditorTab[]
  active: string | null
  previews: Record<string, FilePreview | 'loading' | undefined>
  onSelect(id: string): void
  onClose(id: string): void
  onOpenExternal(path: string): void
}

export function EditorArea({ tabs, active, previews, onSelect, onClose, onOpenExternal }: Props) {
  const tab = tabs.find((t) => t.id === active) ?? null
  const preview = tab ? previews[tab.path] : undefined
  return (
    <section className="editor">
      <div className="tabstrip" role="tablist">
        {tabs.map((t) => (
          <div
            key={t.id}
            role="tab"
            aria-selected={t.id === active}
            className={`etab ${t.id === active ? 'on' : ''}`}
            onClick={() => onSelect(t.id)}
            title={t.path}
          >
            {IMG_RE.test(t.path) ? <Image className="fi" /> : MESH_RE.test(t.path) ? <Cube className="fi" /> : RAW_RE.test(t.path) ? <NgspiceMark className="fi" /> : THERMAL_RE.test(t.path) ? <ElmerMark className="fi" /> : SPARAM_RE.test(t.path) ? <OpenemsMark className="fi" /> : <Doc className="fi" />}
            <span className="nm">{t.title}</span>
            <button
              className="x"
              aria-label={`Close ${t.title}`}
              onClick={(e) => {
                e.stopPropagation()
                onClose(t.id)
              }}
            >
              <Close />
            </button>
          </div>
        ))}
      </div>
      <div className="stage-area">
        {!tab && (
          <div className="empty">
            <span className="ic2">
              <Cube />
            </span>
            <div className="t">Open a file from the explorer, or ask the agent for a board and watch its files appear.</div>
            <div className="f">text, images, PDF, GLB meshes, board STEP files, ngspice waveforms, Elmer heat maps and openEMS S-parameter plots open here</div>
          </div>
        )}
        {tab && (preview === undefined || preview === 'loading') && <div className="empty">loading…</div>}
        {tab && preview && preview !== 'loading' && <Preview p={preview} onOpenExternal={onOpenExternal} />}
      </div>
    </section>
  )
}

function Preview({ p, onOpenExternal }: { p: FilePreview; onOpenExternal(path: string): void }) {
  if (p.kind === 'missing') return <div className="empty">This file is gone from disk.</div>
  if (p.kind === 'image') return <ImageView p={p} />
  if (p.kind === 'pdf') return <PdfView p={p} />
  if (p.kind === 'model3d') return <ModelView p={p} />
  if (p.kind === 'cad') return <CadView p={p} onOpenExternal={onOpenExternal} />
  if (p.kind === 'waveform') return <WaveformView p={p} />
  if (p.kind === 'thermal') return <ThermalView p={p} />
  if (p.kind === 'thermal3d') return <Thermal3dView p={p} />
  if (p.kind === 'structural') return <StructuralView p={p} />
  if (p.kind === 'flow') return <FlowView p={p} />
  if (p.kind === 'coupled') return <CoupledView p={p} />
  if (p.kind === 'raw') return <RawView p={p} />
  if (p.kind === 'sparams') return <SparamView p={p} />
  if (p.kind === 'field') return <FieldView p={p} />
  if (p.kind === 'sparams_error') {
    return (
      <div className="empty">
        <div className="t">This file could not be read as an openEMS report.</div>
        <div className="f">{p.error}</div>
        <button className="sbbtn" onClick={() => onOpenExternal(p.path)}>
          Open with the system app
        </button>
      </div>
    )
  }
  if (p.kind === 'thermal_error') {
    return (
      <div className="empty">
        <div className="t">This file could not be read as an Elmer thermal report.</div>
        <div className="f">{p.error}</div>
        <button className="sbbtn" onClick={() => onOpenExternal(p.path)}>
          Open with the system app
        </button>
      </div>
    )
  }
  if (p.kind === 'waveform_error') {
    return (
      <div className="empty">
        <div className="t">This raw file could not be read as an ngspice waveform.</div>
        <div className="f">{p.error}</div>
        <button className="sbbtn" onClick={() => onOpenExternal(p.path)}>
          Open with the system app
        </button>
      </div>
    )
  }
  if (p.kind === 'binary') {
    return (
      <div className="empty">
        <div className="t">
          {p.path} is a {fmtSize(p.size)} binary file with no viewer in this window. Nothing is invented to fill the panel.
        </div>
        <button className="sbbtn" onClick={() => onOpenExternal(p.path)}>
          Open with the system app
        </button>
      </div>
    )
  }
  return (
    <div className="textview">
      <pre>{p.text}</pre>
      <div className="fmeta">
        {p.path} · {fmtSize(p.size)}
        {p.truncated ? ' · showing the first 2 MB' : ''}
      </div>
    </div>
  )
}
