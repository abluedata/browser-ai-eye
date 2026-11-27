// This outer worker owns the Tesseract worker, including during its initialization.
import Tesseract from './vendor/ocr/tesseract.esm.min.js'

self.onmessage = async ({ data: { png, languages } }) => {
  const asset = (name) =>
    new URL('./vendor/ocr/' + name, self.location.href).href
  let worker
  try {
    worker = await Tesseract.createWorker(languages, undefined, {
      workerPath: asset('worker.min.js'),
      workerBlobURL: false,
      corePath: asset('tesseract-core-simd.js'),
      langPath: asset('lang'),
      errorHandler: () => self.postMessage({ failed: true })
    })
    const { data } = await worker.recognize(png)
    self.postMessage({ text: data.text.trim() })
  } catch {
    self.postMessage({ failed: true })
  } finally {
    await worker?.terminate()
  }
}
