import { Center, VStack, Icon, Text } from "@hope-ui/solid"
import { Motion } from "solid-motionone"
import { useContextMenu } from "solid-contextmenu"
import { batch, Show } from "solid-js"
import { CenterLoading, LinkWithPush, ImageWithError } from "~/components"
import { usePath, useRouter, useUtil, useT } from "~/hooks"
import { checkboxOpen, getMainColor, local, selectIndex } from "~/store"
import { FaRegularStar, FaSolidStar } from "solid-icons/fa"
import { isObjFavorite, toggleObjFavorite } from "./collect"
import { ObjType, StoreObj } from "~/types"
import { hoverColor } from "~/utils"
import { getIconByObj } from "~/utils/icon"
import { CipherCopyButton } from "./CipherCopyButton"
import { ItemCheckbox, useSelectWithMouse } from "./helper"

export const GridItem = (props: { obj: StoreObj; index: number }) => {
  const t = useT()
  const { isHide } = useUtil()
  if (isHide(props.obj)) {
    return null
  }
  const { setPathAs } = usePath()
  const objIcon = (
    <Icon
      color={getMainColor()}
      boxSize={`${parseInt(local["grid_item_size"]) - 30}px`}
      as={getIconByObj(props.obj)}
    />
  )
  const { show } = useContextMenu({ id: 1 })
  const { pushHref, to, pathname } = useRouter()
  const { openWithDoubleClick, toggleWithClick, restoreSelectionCache } =
    useSelectWithMouse()
  const favorited = () => isObjFavorite(pathname(), props.obj)
  // 压缩包固定走预览页（而不是被"下载优先"等设置带去下载页），
  // 这样进入后 archive 预览能直接把纯图片包无缝打开成图片。
  const itemHref = () => {
    const href = pushHref(props.obj.name)
    if (props.obj.type === ObjType.ARCHIVE) {
      return `${href}${href.includes("?") ? "&" : "?"}preview=archive`
    }
    // 网格模式下点击图片进入图像预览器（列表模式仍走 lightGallery）。
    if (props.obj.type === ObjType.IMAGE) {
      return `${href}${href.includes("?") ? "&" : "?"}preview=image`
    }
    return href
  }
  return (
    <Motion.div
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.2 }}
      style={{
        width: "100%",
      }}
    >
      <VStack
        classList={{ selected: !!props.obj.selected }}
        class="grid-item viselect-item"
        data-index={props.index}
        w="$full"
        p="$1"
        spacing="$1"
        rounded="$lg"
        transition="all 0.3s"
        _hover={{
          transform: "scale(1.06)",
          bgColor: hoverColor(),
        }}
        as={LinkWithPush}
        href={props.obj.name}
        cursor={
          openWithDoubleClick() || toggleWithClick() ? "default" : "pointer"
        }
        bgColor={props.obj.selected ? hoverColor() : undefined}
        on:dblclick={() => {
          if (!openWithDoubleClick()) return
          selectIndex(props.index, true, true)
          to(itemHref())
        }}
        on:click={(e: MouseEvent) => {
          e.preventDefault()
          if (openWithDoubleClick()) return
          if (e.ctrlKey || e.metaKey || e.shiftKey) return
          if (!restoreSelectionCache()) return
          if (toggleWithClick())
            return selectIndex(props.index, !props.obj.selected)
          to(itemHref())
        }}
        onMouseEnter={() => {
          setPathAs(props.obj.name, props.obj.is_dir, true)
        }}
        onContextMenu={(e: MouseEvent) => {
          batch(() => {
            // if (!checkboxOpen()) {
            //   toggleCheckbox();
            // }
            selectIndex(props.index, true, true)
          })
          show(e, { props: props.obj })
        }}
      >
        <Center
          class="item-thumbnail"
          h={`${parseInt(local["grid_item_size"])}px`}
          w="$full"
          cursor={props.obj.type !== ObjType.IMAGE ? "inherit" : "pointer"}
          on:click={(e: MouseEvent) => {
            if (props.obj.type !== ObjType.IMAGE) return
            if (e.ctrlKey || e.metaKey || e.shiftKey) return
            if (!restoreSelectionCache()) return
            // 网格模式：图片走图像预览器（文件预览页），不是 lightGallery。
            if (!openWithDoubleClick()) {
              to(itemHref())
              e.preventDefault()
              e.stopPropagation()
            }
          }}
          pos="relative"
        >
          <Show when={checkboxOpen()}>
            <ItemCheckbox
              pos="absolute"
              left="$1"
              top="$1"
              // colorScheme="neutral"
              on:mousedown={(e: MouseEvent) => {
                e.stopPropagation()
              }}
              on:click={(e: MouseEvent) => {
                e.stopPropagation()
              }}
              checked={props.obj.selected}
              onChange={(e: any) => {
                selectIndex(props.index, e.target.checked)
              }}
            />
          </Show>
          <Icon
            as={favorited() ? FaSolidStar : FaRegularStar}
            pos="absolute"
            left="$2"
            style={{
              top: "24px",
              filter: "drop-shadow(0 0 2px rgba(0,0,0,0.6))",
            }}
            boxSize="$5"
            color={favorited() ? "$warning9" : "$neutral8"}
            zIndex="$10"
            cursor="pointer"
            opacity={favorited() ? 1 : 0.75}
            title={
              favorited()
                ? t("home.toolbar.uncollect")
                : t("home.toolbar.collect")
            }
            on:mousedown={(e: MouseEvent) => {
              e.stopPropagation()
            }}
            on:click={(e: MouseEvent) => {
              e.preventDefault()
              e.stopPropagation()
              void toggleObjFavorite(pathname(), props.obj)
            }}
          />
          <Show when={props.obj.thumb} fallback={objIcon}>
            <ImageWithError
              maxH="$full"
              maxW="$full"
              rounded="$lg"
              shadow="$md"
              fallback={<CenterLoading size="lg" />}
              fallbackErr={objIcon}
              src={props.obj.thumb}
              loading="lazy"
            />
          </Show>
        </Center>
        <Text
          css={{
            whiteSpace: "nowrap",
            textOverflow: "ellipsis",
          }}
          w="$full"
          overflow="hidden"
          textAlign="center"
          fontSize="$sm"
          title={props.obj.name}
        >
          {props.obj.name}
          <CipherCopyButton obj={props.obj} />
        </Text>
      </VStack>
    </Motion.div>
  )
}
