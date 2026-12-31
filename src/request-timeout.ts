import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import type { ClientRequest } from 'node:http'

/** How long a request to a speaker may take, including connecting to it, before it is cancelled, in milliseconds */
export interface RequestTimeouts {
	/** For reading something from the speaker */
	read: number
	/** For telling it to do something, which can take longer, such as adding a long playlist to the queue */
	command: number
}

const DEFAULT_TIMEOUTS: RequestTimeouts = { read: 10_000, command: 30_000 }
/** Published by Node for every request made with `node:http`, which is what the Sonos library uses */
const REQUEST_START = 'http.client.request.start'

/**
 * Cancel requests to speakers which get no answer. The Sonos library has no time limit and no way to give it one, so
 * a speaker which never answers would leave the request, and its connection, open. The time is counted from the start
 * of the request, as `request.setTimeout` only starts once connected, which dropped packets can prevent for a long
 * time. Only the library's control requests, known by their SOAPAction header, are affected.
 *
 * Returns a function which stops doing this.
 */
export function LimitSonosRequests(timeouts: RequestTimeouts = DEFAULT_TIMEOUTS): () => void {
	const limit = (message: unknown): void => {
		const { request } = message as { request: ClientRequest }
		const action = request.getHeader('soapaction')
		if (action === undefined) return

		const ms = String(action).includes('#Get') ? timeouts.read : timeouts.command
		const deadline = setTimeout(
			() => request.destroy(new Error(`No answer from the speaker after ${ms / 1000} seconds`)),
			ms,
		)
		request.once('close', () => clearTimeout(deadline))
	}
	subscribe(REQUEST_START, limit)
	return () => {
		unsubscribe(REQUEST_START, limit)
	}
}
