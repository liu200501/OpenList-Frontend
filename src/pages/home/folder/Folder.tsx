import {
  lazy,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  Switch,
  Match,
  on,
} from "solid-js"
import { layout, setLayout } from "~/store"
import { ContextMenu } from "./context-menu"
import { Pager } from "./Pager"
import { useLink, useT } from "~/hooks"
import { objStore, ObjStore, State, local } from "~/store"
import { Obj, ObjType } from "~/types"
import { bus } from "~/utils"
import lightGallery from "lightgallery"
import lgThumbnail from "lightgallery/plugins/thumbnail"
import lgZoom from "lightgallery/plugins/zoom"
import lgRotate from "lightgallery/plugins/rotate"
import lgAutoplay from "lightgallery/plugins/autoplay"
import lgFullscreen from "lightgallery/plugins/fullscreen"
import "lightgallery/css/lightgallery-bundle.css"
import { LightGallery } from "lightgallery/lightgallery"
import { Search } from "./Search"
import { Preview } from "../previews/image"
import { getPlatform } from "~/utils/compatibility"
import { ext } from "~/utils"

const ListLayout = lazy(() => import("./List"))
const GridLayout = lazy(() => import("./Grid"))
const ImageLayout = lazy(() => import("./Images"))

// 视频扩展名列表，可根据需要增删
const VIDEO_EXTS = ["mp4", "mkv", "avi", "mov", "flv", "ts", "webm", "m4v"]
const HEIF_EXTS = new Set(["heic", "heif", "avif", "vvc", "avc"])

const isVideo = (name: string) => {
  const extension = name.split(".").pop()?.toLowerCase() || ""
  return VIDEO_EXTS.includes(extension)
}

const isImageObj = (obj: { name: string; type: ObjType }) =>
  obj.type === ObjType.IMAGE || HEIF_EXTS.has(ext(obj.name).toLowerCase())

// 记录已自动进入过查看器的文件夹，用户退出后不重复拉回。
const autoViewerSeen: Record<string, boolean> = {}

/** Windows / Android: folders containing only images open the fullscreen image viewer directly. */
const canAutoViewer = () => {
  const platform = getPlatform()
  return platform === "Windows" || platform === "Android"
}

const Folder = () => {
  const { rawLink } = useLink()
  const images = createMemo(() =>
    objStore.objs.filter((obj) => !obj.is_dir && isImageObj(obj)),
  )
  const [autoViewer, setAutoViewer] = createSignal(false)
  let autoViewerConsumed = false

  const autoViewerKey = () => `${location.pathname}|${location.search}`

  // objs/provider/hasThumbnails 变化时决定是否自动切网格；
  // 不满足条件时不做任何事，layout() 会自动回退到用户默认布局。
  createEffect(
    on(
      [
        () => objStore.objs,
        () => objStore.provider,
        () => objStore.hasThumbnails,
      ],
      ([objs]) => {
        if (objs.length === 0) return
        const allVideos = objs.every((obj) => !obj.is_dir && isVideo(obj.name))
        const cryptWithThumbnails =
          objStore.provider === "Crypt" && objStore.hasThumbnails

        if ((allVideos || cryptWithThumbnails) && layout() !== "grid") {
          // setLayout 会按当前 pathname 记录布局，只影响这个文件夹。
          setLayout("grid")
        }
      },
    ),
  )

  // 平台符合 + 文件夹里只有图片（无子目录、无其它文件）时，
  // 首次渲染直接挂载全屏图像查看器：只改 store，不跳路由、不 loading。
  createEffect(
    on([() => objStore.objs, () => objStore.state], ([objs]) => {
      if (!canAutoViewer() || autoViewerConsumed) return
      if (autoViewerSeen[autoViewerKey()]) return
      if (objs.length === 0 || objStore.state !== State.Folder) return
      if (!objs.every((o) => !o.is_dir && isImageObj(o))) return

      autoViewerConsumed = true
      autoViewerSeen[autoViewerKey()] = true
      const first = objs[0]
      ObjStore.setObj(first)
      ObjStore.setRawUrl(rawLink(first))
      setAutoViewer(true)
    }),
  )

  let dynamicGallery: LightGallery | undefined
  const initGallery = () => {
    dynamicGallery = lightGallery(document.createElement("div"), {
      addClass: "lightgallery-container",
      dynamic: true,
      thumbnail: local["show_gallery_thumbnails"] === "visible",
      plugins: [lgZoom, lgThumbnail, lgRotate, lgAutoplay, lgFullscreen],
      dynamicEl: images().map((obj) => {
        const raw = rawLink(obj, true)
        return {
          src: raw,
          thumb: obj.thumb === "" ? raw : obj.thumb,
          subHtml: `<h4>${obj.name}</h4>`,
        }
      }),
    })
  }
  createEffect(
    on([images, () => local["show_gallery_thumbnails"]], () => {
      dynamicGallery?.destroy()
      dynamicGallery = undefined
    }),
  )
  bus.on("gallery", (name) => {
    if (!dynamicGallery) {
      initGallery()
    }
    dynamicGallery?.openGallery(images().findIndex((obj) => obj.name === name))
  })
  onCleanup(() => {
    bus.off("gallery")
    dynamicGallery?.destroy()
  })
  const t = useT()
  return (
    <>
      <Switch>
        <Match when={autoViewer()}>
          <Preview
            images={images() as Obj[]}
            fullView={getPlatform() === "Android"}
            nativeFullscreen={getPlatform() === "Android"}
            onExit={() => {
              setAutoViewer(false)
              autoViewerConsumed = true
            }}
          />
        </Match>
        <Match when={layout() === "list"}>
          <ListLayout />
        </Match>
        <Match when={layout() === "grid"}>
          <GridLayout />
        </Match>
        <Match when={layout() === "image"}>
          <ImageLayout images={images()} />
        </Match>
      </Switch>
      <Pager />
      <Search />
      <ContextMenu />
    </>
  )
}

export default Folder
