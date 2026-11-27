export async function readScreenshot(png, languages) {
  const worker = new Worker(new URL('./ocr-worker.js', import.meta.url), {
    type: 'module'
  })
  let timer
  try {
    const text = await new Promise((resolve, reject) => {
      const fail = () =>
        reject(new Error('浏览器文字识别失败，请重新截图或重新加载扩展。'))
      worker.onerror = fail
      worker.onmessage = ({ data }) =>
        data.failed ? fail() : resolve(data.text)
      timer = setTimeout(
        () => reject(new Error('识别超时，请缩小截图区域再发送。')),
        60000
      )
      worker.postMessage({ png, languages })
    })
    if (!text)
      throw new Error('截图中未识别到文字，请放大页面或重新框选文字区域。')
    if (text.length > 32000)
      throw new Error('识别文字超过 32000 字，请缩小框选区域。')
    return text
  } finally {
    clearTimeout(timer)
    worker.terminate()
  }
}
