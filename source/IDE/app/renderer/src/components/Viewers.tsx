/**
 * Viewers for the files a run produces, chosen by the preview kind the main
 * process reports:
 *
 * - pdf: the browser's own PDF viewer in a frame;
 * - image: PNG, JPG, GIF, WEBP and SVG as pictures;
 * - model3d: a GLB through three.js;
 * - cad: a STEP file. No browser renders STEP, so when the file sits beside a
 *   KiCAD board the IDE exports that board to GLB with kicad-cli and shows the
 *   GLB, labelled as a converted view. The download is still the STEP. With no
 *   board beside it the tab says a converter arrives with FreeCAD in phase 2.
 *
 * Bytes travel over the IDE's `pallas-file://` protocol, never as data URLs.
 */
import { useEffect, useState } from 'react'
import type { FilePreview, StepConversion } from '../../../preload/api'
import { errText } from '../errors'
import { Board3D } from './Board3D'
import { Cube, Doc } from './icons'
import { fmtSize } from './SideBar'

const api = window.pallas

export function PdfView({ p }: { p: Extract<FilePreview, { kind: 'pdf' }> }) {
  return (
    <div className="docview">
      <iframe className="docframe" src={`${p.url}#view=FitH`} title={p.path} />
      <div className="fmeta">
        {p.path} · {fmtSize(p.size)} · PDF
      </div>
    </div>
  )
}

export function ImageView({ p }: { p: Extract<FilePreview, { kind: 'image' }> }) {
  return (
    <div className="imgview">
      <img src={p.url} alt={p.path} />
      <div className="fmeta">
        {p.path} · {fmtSize(p.size)}
      </div>
    </div>
  )
}

export function ModelView({ p }: { p: Extract<FilePreview, { kind: 'model3d' }> }) {
  return (
    <div className="docview">
      <Board3D url={p.url} />
      <div className="fmeta">
        {p.path} · {fmtSize(p.size)} · exported by KiCAD
      </div>
    </div>
  )
}

export function CadView({ p, onOpenExternal }: { p: Extract<FilePreview, { kind: 'cad' }>; onOpenExternal(path: string): void }) {
  const [conv, setConv] = useState<StepConversion | 'working' | { error: string } | null>(null)
  useEffect(() => {
    setConv(null)
    if (!p.converter) return
    setConv('working')
    api.workspace
      .convertStep(p.path)
      .then(setConv)
      .catch((err: unknown) => setConv({ error: errText(err) }))
  }, [p.path, p.converter])

  if (!p.converter) {
    return (
      <div className="empty">
        <span className="ic2">
          <Cube />
        </span>
        <div className="t">STEP needs FreeCAD to be shown here.</div>
        <div className="f">
          {p.path} is solid geometry for mechanical CAD. No KiCAD board sits beside it, and FreeCAD is not ready on this
          machine, so the IDE cannot make a converted view. Install FreeCAD from its tab, or open the file elsewhere.
        </div>
        <button className="sbbtn" onClick={() => onOpenExternal(p.path)}>
          Open with the system app
        </button>
      </div>
    )
  }
  if (conv === null || conv === 'working') {
    return (
      <div className="empty">
        <span className="ic2">
          <Cube />
        </span>
        <div className="t">{p.board ? 'Converting the board beside this STEP file to a viewable mesh…' : 'Converting this STEP file to a viewable mesh with FreeCAD…'}</div>
        <div className="f">{p.board ? `kicad-cli pcb export glb on ${p.board}` : `FreeCADCmd reads ${p.path} and writes a GLB`}</div>
      </div>
    )
  }
  if ('error' in conv) {
    return (
      <div className="empty">
        <span className="ic2">
          <Doc />
        </span>
        <div className="t">The converted view could not be made.</div>
        <div className="f">{conv.error}</div>
        <button className="sbbtn" onClick={() => onOpenExternal(p.path)}>
          Open the STEP with the system app
        </button>
      </div>
    )
  }
  return (
    <div className="docview">
      <Board3D url={conv.url} caption="converted view" />
      <div className="fmeta">
        {p.path} · {fmtSize(p.size)} ·{' '}
        {conv.converter === 'kicad-cli' ? `this is a converted view made from ${conv.board} with kicad-cli` : 'this is a converted view made from the STEP file itself with FreeCAD'}; the STEP file
        itself is unchanged and is what you share
      </div>
    </div>
  )
}
