import { singleFileLimit } from './options.mjs'
// Both clients stream one original at a time to the local queue. No client paths
// or source filenames go to the provider. Preview does not create a draft.
export async function submitWithFiles(send, body, files, progress, signal) {
  if (!files.length) return send('/batches', body, true)
  const { draft } = await send('/sources', {
    count: files.length,
    connection_id: body.connection_id,
    provider: body.provider,
  })
  const prefix = '/sources/' + draft + '/'
  try {
    for (const [n, file] of files.entries()) {
      signal?.throwIfAborted()
      progress?.(n + 1, files.length)
      const record =
        !file.size || file.size > singleFileLimit
          ? { invalid: file.size ? 'large' : 'empty' }
          : file
      await send(prefix + (n + 1), record, false, signal)
    }
    signal?.throwIfAborted()
    progress?.(files.length, files.length, true)
    return await send('/batches', { ...body, local_source: draft }, true)
  } catch (e) {
    await send(prefix + 'abort', {}).catch(() => {})
    if (signal?.aborted) throw Error('已取消本地暂存，没有提交生图。')
    throw e
  }
}
