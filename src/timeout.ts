/**
 * Wait for a promise, but only for so long. The Sonos library's requests have no time limit, so a speaker which
 * accepts a connection and never answers would otherwise be waited for indefinitely.
 */
export async function withTimeout<T>(promise: Promise<T> | T, ms: number): Promise<T> {
	let timer: NodeJS.Timeout | undefined
	const expired = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error(`No answer after ${ms / 1000} seconds`)), ms)
	})
	try {
		return await Promise.race([promise, expired])
	} finally {
		clearTimeout(timer)
	}
}
