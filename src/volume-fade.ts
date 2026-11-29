import type { SonosDevice } from '@svrooij/sonos'

/** The shortest time between two volume changes sent to a speaker */
export const FADE_STEP_MS = 200

/**
 * The volumes to step through when fading from `from` to `to`, not including `from`.
 * There is one step per volume point, unless the fade is too short for that, and the last step is always `to`.
 */
export function planFade(from: number, to: number, durationMs: number): { volumes: number[]; intervalMs: number } {
	const distance = Math.abs(to - from)
	if (distance === 0) return { volumes: [], intervalMs: 0 }

	const stepCount = Math.max(1, Math.min(distance, Math.floor(durationMs / FADE_STEP_MS)))
	const volumes = Array.from({ length: stepCount }, (_, i) => Math.round(from + ((to - from) * (i + 1)) / stepCount))
	return { volumes, intervalMs: durationMs / stepCount }
}

/** Resolves after `ms`, or as soon as the signal is aborted */
async function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) return resolve()
		const done = (): void => {
			clearTimeout(timer)
			signal.removeEventListener('abort', done)
			resolve()
		}
		const timer = setTimeout(done, ms)
		signal.addEventListener('abort', done, { once: true })
	})
}

/**
 * Fades the volume of speakers over a chosen time.
 *
 * Sonos has no volume fade with a chosen duration (its own ramp runs at a speed the speaker decides),
 * so the volume is stepped from here. Only one fade runs per speaker: starting another volume change cancels it.
 */
/** A fade which is under way */
interface RunningFade {
	controller: AbortController
	/**
	 * The volumes the speaker is expected to report while the fade runs: the one it started from and every step
	 * sent so far. Not known until the starting volume has been read.
	 */
	expected: Set<number> | undefined
}

export class VolumeFader {
	private readonly active = new Map<string, RunningFade>()

	/** Stop the fade of a speaker, leaving the volume where it got to */
	public cancel(device: SonosDevice): void {
		this.active.get(device.Uuid)?.controller.abort()
		this.active.delete(device.Uuid)
	}

	/** Stop the fades of every speaker, for when the connection to the speakers is closed */
	public cancelAll(): void {
		for (const fade of this.active.values()) fade.controller.abort()
		this.active.clear()
	}

	/**
	 * Tell the fader about a volume which a speaker has reported. A volume which the fade did not send means
	 * something else changed it, such as the Sonos app, so the fade stops instead of overwriting that change.
	 * A change to one of the volumes the fade sent cannot be told apart from the speaker reporting the fade itself.
	 */
	public noteVolume(device: SonosDevice, volume: number): void {
		const fade = this.active.get(device.Uuid)
		if (!fade?.expected || fade.expected.has(volume)) return
		this.cancel(device)
	}

	/** Set the volume straight away, cancelling a fade in progress */
	public async set(device: SonosDevice, volume: number): Promise<void> {
		this.cancel(device)
		await device.SetVolume(volume)
	}

	/** Change the volume to `target` over `seconds`. Resolves when the fade has finished or was cancelled. */
	public async fade(device: SonosDevice, target: number, seconds: number): Promise<void> {
		if (!(seconds > 0)) {
			this.cancel(device)
			await device.SetVolume(target)
			return
		}
		await this.ramp(device, seconds, () => target)
	}

	/** Change the volume by `delta` over `seconds`, based on the volume when the fade starts */
	public async fadeBy(device: SonosDevice, delta: number, seconds: number): Promise<void> {
		if (!(seconds > 0)) {
			this.cancel(device)
			await device.SetRelativeVolume(delta)
			return
		}
		await this.ramp(device, seconds, (current) => Math.min(100, Math.max(0, current + delta)))
	}

	/**
	 * Fade to the volume `targetFor` works out from the current volume.
	 * The fade is registered before the current volume is read, so a volume change made meanwhile cancels it.
	 */
	private async ramp(device: SonosDevice, seconds: number, targetFor: (current: number) => number): Promise<void> {
		this.cancel(device)
		const fade: RunningFade = { controller: new AbortController(), expected: undefined }
		const { signal } = fade.controller
		this.active.set(device.Uuid, fade)
		try {
			const rendering = device.RenderingControlService
			const [reading, fixed] = await Promise.all([
				rendering.GetVolume({ InstanceID: 0, Channel: 'Master' }),
				// Not every speaker can say, and then it is better to try the fade than to refuse it
				rendering.GetOutputFixed().then(
					(result) => result.CurrentFixed,
					() => false,
				),
			])
			if (signal.aborted) return
			if (fixed) throw new Error(`${device.Name} has a fixed volume, so its volume cannot be changed`)

			const start = reading.CurrentVolume
			const expected = new Set([start])
			fade.expected = expected

			const { volumes, intervalMs } = planFade(start, targetFor(start), seconds * 1000)
			const startedAt = Date.now()
			for (const [i, volume] of volumes.entries()) {
				// Schedule against the start time, so the time taken to send each step does not stretch the fade
				await sleep(startedAt + (i + 1) * intervalMs - Date.now(), signal)
				if (signal.aborted) return
				// Noted before it is sent, as the speaker can report it before the request has finished
				expected.add(volume)
				await device.SetVolume(volume)
			}
		} finally {
			if (this.active.get(device.Uuid) === fade) this.active.delete(device.Uuid)
		}
	}
}
