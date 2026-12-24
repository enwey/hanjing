export interface ImageCompressOptions {
  maxSizeBytes?: number
  maxDimension?: number
  minWidth?: number
  minHeight?: number
  allowedMimeTypes?: string[]
}

export interface PreparedImageResult {
  fileData: string
  mimeType: string
  fileName: string
  width: number
  height: number
  size: number
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = dataUrl
  })
}

function dataUrlByteSize(dataUrl: string): number {
  const base64 = dataUrl.split(',')[1] || ''
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.floor((base64.length * 3) / 4) - padding
}

function renderCanvas(img: HTMLImageElement, width: number, height: number, mimeType: string, quality: number): string {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL(mimeType, quality)
}

/**
 * 在不明显损失画质的前提下，将超限图片自动压缩到目标体积（默认 2MB）以内；
 * 未超过目标体积时直接返回原图数据，不做任何重编码。
 */
export async function prepareImageForUpload(
  file: File,
  options: ImageCompressOptions = {}
): Promise<PreparedImageResult> {
  const maxSizeBytes = options.maxSizeBytes ?? 2 * 1024 * 1024
  const maxDimension = options.maxDimension ?? 2000
  const minWidth = options.minWidth ?? 0
  const minHeight = options.minHeight ?? 0

  const originalDataUrl = await readFileAsDataUrl(file)
  const img = await loadImage(originalDataUrl)
  const width = img.naturalWidth
  const height = img.naturalHeight
  const needsDimensionCap = Math.max(width, height) > maxDimension

  if (file.size <= maxSizeBytes && !needsDimensionCap) {
    return {
      fileData: originalDataUrl,
      mimeType: file.type,
      fileName: file.name,
      width,
      height,
      size: file.size
    }
  }

  // 优先选 WebP（支持透明且压缩率高）；若调用方未允许 WebP（如仅 JPG/PNG），回退到 JPG 或原格式
  const allowed = options.allowedMimeTypes
  let targetMime = file.type || 'image/jpeg'
  if (file.type === 'image/png') {
    if (!allowed || allowed.includes('image/webp')) targetMime = 'image/webp'
    else if (allowed.includes('image/jpeg')) targetMime = 'image/jpeg'
  }
  const targetExt = targetMime === 'image/webp' ? '.webp' : targetMime === 'image/png' ? '.png' : '.jpg'
  const baseName = file.name.replace(/\.[^.]+$/, '') || 'image'
  const targetName = `${baseName}${targetExt}`

  const maxDimScale = needsDimensionCap ? maxDimension / Math.max(width, height) : 1
  const scales = [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.35, 0.3].map((s) => s * maxDimScale)
  const qualities = [0.92, 0.86, 0.8, 0.74]

  let bestDataUrl = originalDataUrl
  let bestSize = dataUrlByteSize(originalDataUrl)
  let bestWidth = width
  let bestHeight = height

  for (const scale of scales) {
    const targetW = Math.round(width * scale)
    const targetH = Math.round(height * scale)
    if (scale < 1 && ((minWidth && targetW < minWidth) || (minHeight && targetH < minHeight))) {
      break
    }

    for (const quality of qualities) {
      const candidate = renderCanvas(img, targetW, targetH, targetMime, quality)
      if (!candidate || !candidate.startsWith(`data:${targetMime}`)) continue
      const candidateSize = dataUrlByteSize(candidate)
      if (candidateSize < bestSize) {
        bestDataUrl = candidate
        bestSize = candidateSize
        bestWidth = targetW
        bestHeight = targetH
      }
      if (candidateSize <= maxSizeBytes) {
        return {
          fileData: candidate,
          mimeType: targetMime,
          fileName: targetName,
          width: targetW,
          height: targetH,
          size: candidateSize
        }
      }
    }
  }

  return {
    fileData: bestDataUrl,
    mimeType: bestDataUrl.startsWith(`data:${targetMime}`) ? targetMime : file.type,
    fileName: bestDataUrl.startsWith(`data:${targetMime}`) ? targetName : file.name,
    width: bestWidth,
    height: bestHeight,
    size: bestSize
  }
}
