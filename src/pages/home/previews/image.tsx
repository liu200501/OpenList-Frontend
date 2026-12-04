import {
  Box,
  Center,
  Flex,
  HStack,
  IconButton,
  Spacer,
  Text,
  Tooltip,
  VStack,
} from "@hope-ui/solid"
import {
  BsArrowClockwise,
  BsArrowCounterclockwise,
  BsInfoCircle,
  BsZoomIn,
  BsZoomOut,
} from "solid-icons/bs"
import { FaSolidAngleLeft, FaSolidAngleRight } from "solid-icons/fa"
import { BsFullscreenExit } from "solid-icons/bs"
import {
  TbArrowAutofitHeight,
  TbArrowAutofitWidth,
  TbArrowAutofitContent,
} from "solid-icons/tb"
import {
  createEffect,
  createSignal,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  type JSX,
} from "solid-js"
import {
  BoxWithFullScreen,
  Error,
  FullLoading,
  ImageWithError,
} from "~/components"
import { useCDN, useRouter, useT, useLink } from "~/hooks"
import { objStore, ObjStore, getSettingNonNegativeInt } from "~/store"
import { Obj, ObjType, ArchiveObj } from "~/types"
import { ext, formatDate, getFileSize, loadScriptIIFE } from "~/utils"
import { runWhenIdle } from "~/utils/image_url_cache"

const HEIF_EXTS = new Set(["heic", "heif", "avif", "vvc", "avc"])
const isHeif = (name: string) => HEIF_EXTS.has(ext(name).toLowerCase())
const ZOOM_MIN = 0.1
const ZOOM_MAX = 10
const ZOOM_WHEEL_FACTOR = 1.08
const ZOOM_BTN_STEP = 0.25
const DEFAULT_PRELOAD_COUNT = 10
const DEFAULT_ARCHIVE_PRELOAD_COUNT = 5
const MAX_PRELOAD_COUNT = 200
const IDLE_BATCH_SIZE = 2

/** Number of images to preload on each side of the current one. */
const getPreloadCount = (archiveScene = false) =>
  Math.min(
    MAX_PRELOAD_COUNT,
    archiveScene
      ? getSettingNonNegativeInt(
          "archive_image_preload_count",
          DEFAULT_ARCHIVE_PRELOAD_COUNT,
        )
      : getSettingNonNegativeInt("image_preload_count", DEFAULT_PRELOAD_COUNT),
  )

interface PreviewProps {
  images?: Obj[]
  navigate?: (name: string) => void
  /** Visual fullscreen (fixed / 100vw / 100vh) without requiring a user gesture. */
  fullView?: boolean
  /** Real native fullscreen (requestFullscreen) requested on mount. */
  nativeFullscreen?: boolean
  /** Called for Escape / the dedicated exit button when used as an auto viewer. */
  onExit?: () => void
}

// ── HEIF decoder ────────────────────────────────────────────────────
const HeifView = (props: {
  src: string
  onLoad?: (w: number, h: number) => void
  style?: any
}) => {
  const t = useT()
  const { libHeifPath } = useCDN()
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal(false)
  let canvas: HTMLCanvasElement | undefined
  let libheif: any
  let decoder: any

  const decode = async (url: string) => {
    try {
      setLoading(true)
      setError(false)
      if (!window.libheif) {
        await loadScriptIIFE(`${libHeifPath()}/libheif.js`, "libheif-script")
      }
      if (!libheif) {
        const wasm = await fetch(`${libHeifPath()}/libheif.wasm`).then((r) => {
          if (!r.ok) throw t("home.preview.failed_decode_wasm")
          return r.arrayBuffer()
        })
        libheif = window.libheif({ wasmBinary: wasm })
        decoder = new libheif.HeifDecoder()
      }
      const buffer = await fetch(url).then((r) => {
        if (!r.ok) throw t("home.preview.failed_fetch_file")
        return r.arrayBuffer()
      })
      const images = decoder.decode(buffer)
      if (!images?.length) throw t("home.preview.no_decodable_image")
      const img = images[0]
      const w = img.get_width()
      const h = img.get_height()
      if (!canvas) return
      canvas.width = w
      canvas.height = h
      const imageData = new ImageData(w, h)
      await new Promise<void>((resolve) => {
        img.display(imageData, (data: ImageData | null) => {
          if (!data || !canvas) return resolve()
          canvas.getContext("2d")?.putImageData(data, 0, 0)
          resolve()
        })
      })
      props.onLoad?.(w, h)
      setLoading(false)
    } catch (e) {
      console.error("HEIF decode failed:", e)
      setError(true)
      setLoading(false)
    }
  }

  createEffect(() => {
    if (props.src) decode(props.src)
  })
  onCleanup(() => {
    decoder = null
    libheif = null
  })

  return (
    <>
      <canvas
        ref={canvas}
        style={{
          ...props.style,
          display: loading() || error() ? "none" : "block",
        }}
      />
      <Show when={loading()}>
        <FullLoading />
      </Show>
      <Show when={error()}>
        <Error msg={t("home.preview.failed_load_img")} />
      </Show>
    </>
  )
}

// ── Preview ─────────────────────────────────────────────────────────
const Preview = (props: PreviewProps) => {
  const t = useT()
  const { replace } = useRouter() // ★ 保留但不主动调用
  const { rawLink } = useLink()

  const [scale, setScale] = createSignal(1)
  const [rotation, setRotation] = createSignal(0)
  const [fitMode, setFitMode] = createSignal<"contain" | "height" | "width">(
    "contain",
  )
  const [tx, setTx] = createSignal(0)
  const [ty, setTy] = createSignal(0)
  const [dragging, setDragging] = createSignal(false)
  const [showInfo, setShowInfo] = createSignal(false)
  const [imgSize, setImgSize] = createSignal({ w: 0, h: 0 })
  const [isFullscreen, setIsFullscreen] = createSignal(false)

  let rootRef!: HTMLDivElement
  let areaRef!: HTMLDivElement
  let dragOX = 0
  let dragOY = 0
  let startTx = 0
  let startTy = 0

  let images =
    props.images ||
    objStore.objs.filter(
      (o) => !o.is_dir && (o.type === ObjType.IMAGE || isHeif(o.name)),
    )
  if (images.length === 0) images = [objStore.obj]

  const curIdx = () => images.findIndex((f) => f.name === objStore.obj.name)
  const isArchiveScene = () => !!(objStore.obj as ArchiveObj).archive
  const [firstImageLoaded, setFirstImageLoaded] = createSignal(false)
  // archive 串行预热：一次只发一个 /ae，避免多张同时冷启动拖垮 139 下载。
  let preloadChainGeneration = 0
  let preloadChainActive = false

  // ── 预加载：把前后若干张图缓存到浏览器，并按 url 复用已缓存的 Image ──
  // 缓存上限按预加载窗口的倍数保留，来回翻页时不必重新下载。
  const PRELOAD_CACHE_FACTOR = 4
  const preloadCache = new Map<string, HTMLImageElement>()
  // 尚未开始执行的 idle 预热任务（记录目标图），切图时按新窗口清理。
  const pendingPreloads = new Set<{
    target: string
    cancel: () => void
    start: () => void
  }>()

  const warm = (url: string, needed: Set<string>, onDone?: () => void) => {
    needed.add(url)
    if (!preloadCache.has(url)) {
      const img = new Image()
      if (onDone) {
        img.onload = onDone
        img.onerror = onDone
      }
      img.src = url
      preloadCache.set(url, img)
    } else {
      onDone?.()
    }
  }

  const trimCache = (needed: Set<string>, preloadCount: number) => {
    // 只在缓存明显超过窗口时才淘汰最旧的条目：
    // 保留一定余量，来回翻页可以直接命中，也不会无限增长。
    const maxCache = Math.max(
      preloadCount * 2 + 1,
      preloadCount * PRELOAD_CACHE_FACTOR,
    )
    if (preloadCache.size <= maxCache) return
    const stale = Array.from(preloadCache.keys()).filter(
      (url) => !needed.has(url),
    )
    const toRemove = preloadCache.size - maxCache
    for (let j = 0; j < toRemove && j < stale.length; j++) {
      preloadCache.delete(stale[j])
    }
  }

  const cancelPendingPreloads = (preloadCount: number) => {
    const i = curIdx()
    const inWindow = new Set<string>()
    for (let k = 1; k <= preloadCount; k++) {
      for (const offset of [k, -k]) {
        const idx = (i + offset + images.length) % images.length
        const obj = images[idx]
        if (obj) inWindow.add(rawLink(obj))
      }
    }
    for (const task of pendingPreloads) {
      if (inWindow.has(task.target)) continue
      task.cancel()
      pendingPreloads.delete(task)
    }
  }

  const preloadAround = () => {
    const i = curIdx()
    if (i < 0) return
    const archive = isArchiveScene()
    const preloadCount = getPreloadCount(archive)
    const needed = new Set<string>([objStore.raw_url])
    cancelPendingPreloads(preloadCount)

    // 包内预览：首图没加载完之前不启动其它预热，避免和首图抢带宽。
    if (archive && !firstImageLoaded()) return

    // 普通文件夹场景保持原有行为：同步预热全部（数量仍为 10）。
    if (!archive) {
      for (let k = 1; k <= preloadCount; k++) {
        for (const offset of [k, -k]) {
          const idx = (i + offset + images.length) % images.length
          const obj = images[idx]
          if (!obj || isHeif(obj.name)) continue
          warm(rawLink(obj), needed)
        }
      }
      trimCache(needed, preloadCount)
      return
    }

    // archive 场景：严格串行预热。
    // 远端压缩包每张 /ae 首次请求要解密整个包建立明文块缓存，多张并发会互相
    // 拖慢（实测 6 张并发各卡 60~100s，串行时后续只有 3~5ms）。
    // 因此这里一次只 warm 一张，onload 后再 warm 下一张；切图时递增 generation
    // 让旧队列自然终止。±1 优先，再按距离由近到远预热其余。
    const generation = ++preloadChainGeneration
    if (preloadChainActive) return
    preloadChainActive = true

    // 【验证】先顺序预热当前位置往后的前 N 张（真正的"前几张"），再预热往前 N 张。
    // 避开旧的交错顺序在 i=0 时 -1 经取模跳到压缩包末尾、造成无关的首图跳转。
    const offsets: number[] = []
    for (let k = 1; k <= preloadCount; k++) offsets.push(k)
    for (let k = 1; k <= preloadCount; k++) offsets.push(-k)
    const queue: string[] = []
    const seen = new Set<string>([objStore.raw_url])
    for (const offset of offsets) {
      const idx = (i + offset + images.length) % images.length
      const obj = images[idx]
      if (!obj || isHeif(obj.name)) continue
      const url = rawLink(obj)
      if (seen.has(url)) continue
      seen.add(url)
      queue.push(url)
    }

    const runNext = () => {
      if (generation !== preloadChainGeneration || queue.length === 0) {
        preloadChainActive = false
        trimCache(needed, preloadCount)
        return
      }
      const url = queue.shift()!
      warm(url, needed, () => {
        // 每张完成后再启动下一张，保持串行；用微任务避免同步递归。
        queueMicrotask(runNext)
      })
    }
    runWhenIdle(runNext)
    trimCache(needed, preloadCount)
  }

  // ── ★ 切图时重置视图状态（保持"进入新图 = 初始视图"）──
  // 如果你希望切图保留缩放/旋转，把 resetTransform() 一行删掉即可。
  createEffect(() => {
    objStore.obj.name // 依赖：当前图片变化
    setImgSize({ w: 0, h: 0 })
    setScale(1)
    setRotation(0)
    setTx(0)
    setTy(0)
    setFitMode("contain")
    preloadAround()
  })

  // ── ★ navigation：只改 store，不跳路由 (避免容器每次都缩成0) ──
  const goTo = (obj: Obj) => {
    // 通知外部（如果外部想同步到 URL，由外部决定，不在这里 replace）
    if (props.navigate) props.navigate(obj.name)

    // 关键：更新数据源，Preview 组件本身不卸载
    ObjStore.setObj(obj)
    ObjStore.setRawUrl(rawLink(obj))
  }
  const prev = () => {
    const i = curIdx()
    if (i < 0) return
    const newIdx = (i - 1 + images.length) % images.length
    goTo(images[newIdx])
  }
  const next = () => {
    const i = curIdx()
    if (i < 0) return
    const newIdx = (i + 1) % images.length
    goTo(images[newIdx])
  }

  // ── transforms ──
  const resetTransform = () => {
    setScale(1)
    setRotation(0)
    setTx(0)
    setTy(0)
  }
  const zoomIn = () => setScale((s) => Math.min(s + ZOOM_BTN_STEP, ZOOM_MAX))
  const zoomOut = () => setScale((s) => Math.max(s - ZOOM_BTN_STEP, ZOOM_MIN))
  const rotL = () => setRotation((r) => r - 90)
  const rotR = () => setRotation((r) => r + 90)
  const fitPage = () => {
    setFitMode("contain")
    setScale(1)
    setTx(0)
    setTy(0)
  }
  const fitHeight = () => {
    setFitMode("height")
    setScale(1)
    setTx(0)
    setTy(0)
  }
  const fitWidth = () => {
    setFitMode("width")
    setScale(1)
    setTx(0)
    setTy(0)
  }

  // ── fullscreen toggle ──
  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen()
    } else {
      rootRef?.requestFullscreen()
    }
  }

  // ── wheel: switch file (Ctrl + wheel: zoom) ──
  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    // 包内预览时，archive.tsx 外层也绑定了 wheel；这里阻断冒泡，
    // 保证一次滚轮只翻一页/只缩放一层。文件夹 lightGallery 不经过这里。
    e.stopPropagation()

    if (e.ctrlKey) {
      const rect = areaRef.getBoundingClientRect()
      const cx = e.clientX - rect.left - rect.width / 2
      const cy = e.clientY - rect.top - rect.height / 2
      const oldS = scale()
      const factor = e.deltaY < 0 ? ZOOM_WHEEL_FACTOR : 1 / ZOOM_WHEEL_FACTOR
      const newS = Math.min(Math.max(oldS * factor, ZOOM_MIN), ZOOM_MAX)
      const r = newS / oldS
      setTx(cx - r * (cx - tx()))
      setTy(cy - r * (cy - ty()))
      setScale(newS)
    } else {
      if (e.deltaY < 0) prev()
      else if (e.deltaY > 0) next()
    }
  }

  // ── drag ──
  const onMouseDown = (e: MouseEvent) => {
    if (scale() <= 1 || e.button !== 0) return
    e.preventDefault()
    setDragging(true)
    dragOX = e.clientX
    dragOY = e.clientY
    startTx = tx()
    startTy = ty()
  }
  const onMouseMove = (e: MouseEvent) => {
    if (!dragging()) return
    setTx(startTx + (e.clientX - dragOX))
    setTy(startTy + (e.clientY - dragOY))
  }
  const onMouseUp = () => setDragging(false)
  const onDblClick = (e: MouseEvent) => {
    // 阻止 Windows/Chromium 下双击图片产生蓝色选中高亮
    e.preventDefault()
    toggleFullscreen()
  }

  // ── image load ──
  // ★ 注意：这里不再重置 scale/rotation/tx/ty，
  //   因为切图时 createEffect 已经重置过了。
  //   这里只更新尺寸信息。
  const onImgLoad = (e: Event) => {
    const img = e.target as HTMLImageElement
    setImgSize({ w: img.naturalWidth, h: img.naturalHeight })
    if (!firstImageLoaded()) {
      setFirstImageLoaded(true)
      // 首图可用后再排入远端（±2..N）的空闲预热。
      preloadAround()
    }
  }
  const onHeifLoad = (w: number, h: number) => {
    setImgSize({ w, h })
    if (!firstImageLoaded()) {
      setFirstImageLoaded(true)
      preloadAround()
    }
  }

  // ── keyboard ──
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && props.fullView && props.onExit) {
      e.preventDefault()
      props.onExit()
      return
    }
    switch (e.key) {
      case "ArrowLeft":
        return prev()
      case "ArrowRight":
        return next()
      case "+":
      case "=":
        return zoomIn()
      case "-":
        return zoomOut()
      case "r":
        return rotL()
      case "R":
        return rotR()
      case "0":
        return resetTransform()
      case "i":
        return setShowInfo((v) => !v)
      case "c":
        return fitPage()
      case "h":
        return fitHeight()
      case "w":
        return fitWidth()
      case "f":
        return toggleFullscreen()
    }
  }

  // ── fullscreen detection ──
  const updateFullscreen = () => {
    // 只更新 UI 状态，不动全屏意图：
    // 切图导致节点销毁时浏览器也会发 fullscreenchange，此刻若清掉意图，
    // 新组件就无从恢复全屏。意图只在用户主动退出（toggle/Esc）时清除。
    setIsFullscreen(!!document.fullscreenElement)
  }

  onMount(() => {
    window.addEventListener("keydown", onKey)
    areaRef?.addEventListener("wheel", onWheel, { passive: false })
    document.addEventListener("fullscreenchange", updateFullscreen)
    updateFullscreen()
    preloadAround()
    // 自动进入查看器且要求真全屏（Android）：挂载后请求原生全屏。
    // 浏览器手势策略可能拒绝，失败时静默保留 fullView 视觉全屏。
    if (props.nativeFullscreen && !document.fullscreenElement) {
      rootRef?.requestFullscreen?.().catch(() => {})
    }
  })
  onCleanup(() => {
    window.removeEventListener("keydown", onKey)
    areaRef?.removeEventListener("wheel", onWheel)
    document.removeEventListener("fullscreenchange", updateFullscreen)
    preloadCache.clear()
  })

  const imgTransform = () =>
    `translate(${tx()}px,${ty()}px) scale(${scale()}) rotate(${rotation()}deg)`
  const cursor = () =>
    scale() > 1 ? (dragging() ? "grabbing" : "grab") : "default"

  const imgStyle = (): JSX.CSSProperties => ({
    "max-width": "100%",
    "max-height": "100%",
    ...(fitMode() === "contain"
      ? { width: "auto", height: "auto", "object-fit": "contain" }
      : fitMode() === "height"
        ? { height: "100%", width: "auto" }
        : { width: "100%", height: "auto" }),
  })

  // ── render ──────────────────────────────────────────────────────
  return (
    <div
      id="preview-root"
      ref={rootRef}
      style={{
        width: "100%",
        height: "100%",
        "user-select": "none",
        "-webkit-user-select": "none",
      }}
    >
      <BoxWithFullScreen
        w="$full"
        h="70vh"
        isFullView={props.fullView}
        extraButtons={
          props.fullView && props.onExit ? (
            <Tooltip label="Exit viewer">
              <IconButton
                aria-label="Exit viewer"
                icon={<BsFullscreenExit />}
                variant="ghost"
                size="sm"
                onClick={props.onExit}
              />
            </Tooltip>
          ) : undefined
        }
      >
        <VStack w="$full" h="$full">
          {/* ── Toolbar ── */}
          <Flex
            w="$full"
            bg="$neutral1"
            p="$2"
            position={isFullscreen() ? "absolute" : "relative"}
            top={isFullscreen() ? "0" : undefined}
            left={isFullscreen() ? "0" : undefined}
            zIndex="$docked"
            transition="opacity 0.3s ease"
            opacity={isFullscreen() ? "0.7" : undefined}
            _hover={{ opacity: isFullscreen() ? "1" : undefined }}
          >
            <HStack spacing="$1">
              <Show when={curIdx() > 0}>
                <Tooltip label={`${t("home.preview.previous")} (←)`}>
                  <IconButton
                    icon={<FaSolidAngleLeft />}
                    aria-label={t("home.preview.previous")}
                    variant="ghost"
                    size="sm"
                    onClick={prev}
                  />
                </Tooltip>
              </Show>
              <Show when={curIdx() < images.length - 1}>
                <Tooltip label={`${t("home.preview.next")} (→)`}>
                  <IconButton
                    icon={<FaSolidAngleRight />}
                    aria-label={t("home.preview.next")}
                    variant="ghost"
                    size="sm"
                    onClick={next}
                  />
                </Tooltip>
              </Show>
              <Text
                size="sm"
                maxW="280px"
                overflow="hidden"
                ml="$1"
                css={{
                  "text-overflow": "ellipsis",
                  "white-space": "nowrap",
                }}
                display={{ "@initial": "none", "@sm": "block" }}
              >
                {objStore.obj.name}
              </Text>
              <Show when={images.length > 1}>
                <Text color="$neutral11" size="xs">
                  {curIdx() + 1}/{images.length}
                </Text>
              </Show>
            </HStack>
            <Spacer />
            <HStack spacing="$1">
              <Tooltip label={`${t("home.preview.info")} (I)`}>
                <IconButton
                  icon={<BsInfoCircle />}
                  aria-label={t("home.preview.info")}
                  variant={showInfo() ? "subtle" : "ghost"}
                  size="sm"
                  onClick={() => setShowInfo((v) => !v)}
                />
              </Tooltip>

              <Tooltip label={`${t("home.preview.zoom_out")} (−)`}>
                <IconButton
                  icon={<BsZoomOut />}
                  aria-label={t("home.preview.zoom_out")}
                  variant="ghost"
                  size="sm"
                  onClick={zoomOut}
                />
              </Tooltip>
              <Tooltip label={`${t("home.preview.zoom_in")} (+)`}>
                <IconButton
                  icon={<BsZoomIn />}
                  aria-label={t("home.preview.zoom_in")}
                  variant="ghost"
                  size="sm"
                  onClick={zoomIn}
                />
              </Tooltip>
              <Tooltip label={`${t("home.preview.fit_page")} (C)`}>
                <IconButton
                  icon={<TbArrowAutofitContent />}
                  aria-label={t("home.preview.fit_page")}
                  variant="ghost"
                  size="sm"
                  onClick={fitPage}
                />
              </Tooltip>
              <Tooltip label={`${t("home.preview.fit_height")} (H)`}>
                <IconButton
                  icon={<TbArrowAutofitHeight />}
                  aria-label={t("home.preview.fit_height")}
                  variant="ghost"
                  size="sm"
                  onClick={fitHeight}
                />
              </Tooltip>
              <Tooltip label={`${t("home.preview.fit_width")} (W)`}>
                <IconButton
                  icon={<TbArrowAutofitWidth />}
                  aria-label={t("home.preview.fit_width")}
                  variant="ghost"
                  size="sm"
                  onClick={fitWidth}
                />
              </Tooltip>
              <Tooltip label={`${t("home.preview.rotate_left")} (R)`}>
                <IconButton
                  icon={<BsArrowCounterclockwise />}
                  aria-label={t("home.preview.rotate_left")}
                  variant="ghost"
                  size="sm"
                  onClick={rotL}
                />
              </Tooltip>
              <Tooltip label={`${t("home.preview.rotate_right")} (Shift+R)`}>
                <IconButton
                  icon={<BsArrowClockwise />}
                  aria-label={t("home.preview.rotate_right")}
                  variant="ghost"
                  size="sm"
                  onClick={rotR}
                />
              </Tooltip>
            </HStack>
          </Flex>

          {/* ── Image area ── */}
          <Center
            ref={areaRef}
            w="$full"
            h={isFullscreen() ? "$full" : undefined}
            flex="1"
            backgroundColor="$neutral2"
            overflow="hidden"
            cursor={cursor()}
            onMouseDown={onMouseDown}
            onMouseMove={onMouseMove}
            onMouseUp={onMouseUp}
            onMouseLeave={onMouseUp}
            onDblClick={onDblClick}
          >
            <Center
              w="$full"
              h="$full"
              transform={imgTransform()}
              transition={dragging() ? "none" : "transform 0.15s ease"}
              transform-origin="center center"
            >
              <Switch
                fallback={
                  <ImageWithError
                    src={objStore.raw_url}
                    draggable={false}
                    fallback={<FullLoading />}
                    fallbackErr={
                      <Error msg={t("home.preview.failed_load_img")} />
                    }
                    onLoad={onImgLoad}
                    style={{
                      ...imgStyle(),
                      outline: "none",
                      "user-select": "none",
                      "-webkit-user-select": "none",
                    }}
                  />
                }
              >
                <Match when={isHeif(objStore.obj.name)}>
                  <HeifView
                    src={objStore.raw_url}
                    onLoad={onHeifLoad}
                    style={{
                      ...imgStyle(),
                      outline: "none",
                      "user-select": "none",
                      "-webkit-user-select": "none",
                    }}
                  />
                </Match>
              </Switch>
            </Center>

            {/* ── Info overlay ── */}
            <Show when={showInfo()}>
              <Box
                position="absolute"
                bottom="$2"
                left="$2"
                p="$2"
                bg="$blackAlpha9"
                borderRadius="$md"
                zIndex="$docked"
                fontSize="$sm"
                css={{
                  "backdrop-filter": "blur(8px)",
                }}
              >
                <Text color="$whiteAlpha12" fontWeight="$semibold">
                  {objStore.obj.name}
                </Text>
                <Text color="$whiteAlpha11">
                  {getFileSize(objStore.obj.size)}
                </Text>
                <Show when={imgSize().w > 0}>
                  <Text color="$whiteAlpha11">
                    {imgSize().w} × {imgSize().h}px
                  </Text>
                </Show>
                <Text color="$whiteAlpha11">
                  {formatDate(objStore.obj.modified)}
                </Text>
              </Box>
            </Show>
          </Center>
        </VStack>
      </BoxWithFullScreen>
    </div>
  )
}

export { Preview }

export default Preview
