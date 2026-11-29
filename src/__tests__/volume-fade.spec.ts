import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FADE_STEP_MS, VolumeFader, planFade } from '../volume-fade.js'
import { asDevice, fakeDevice } from './helpers.js'

describe('planFade', () => {
	it('steps down one volume point at a time when there is time for it', () => {
		const { volumes, intervalMs } = planFade(5, 0, 10_000)
		expect(volumes).toEqual([4, 3, 2, 1, 0])
		expect(intervalMs).toBe(2000)
	})

	it('never steps faster than the step time', () => {
		const { volumes, intervalMs } = planFade(0, 100, 2000)
		expect(volumes).toHaveLength(2000 / FADE_STEP_MS)
		expect(intervalMs).toBe(FADE_STEP_MS)
		expect(volumes.at(-1)).toBe(100)
	})

	it('only goes up when fading up, and never repeats a volume', () => {
		const { volumes } = planFade(10, 90, 3000)
		expect(volumes).toEqual([...volumes].sort((a, b) => a - b))
		expect(new Set(volumes).size).toBe(volumes.length)
	})

	it('uses a single step when the fade is shorter than a step', () => {
		expect(planFade(80, 20, 50)).toEqual({ volumes: [20], intervalMs: 50 })
	})

	it('does not plan more steps than there are volume points', () => {
		expect(planFade(50, 52, 60_000).volumes).toEqual([51, 52])
	})

	it('plans nothing when already at the target', () => {
		expect(planFade(30, 30, 5000)).toEqual({ volumes: [], intervalMs: 0 })
	})
})

describe('VolumeFader', () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	it('sets the volume straight away when the fade time is 0', async () => {
		const device = fakeDevice('A', 'Kitchen', 50)
		await new VolumeFader().fade(asDevice(device), 20, 0)

		expect(device.SetVolume).toHaveBeenCalledExactlyOnceWith(20)
		expect(device.RenderingControlService.GetVolume).not.toHaveBeenCalled()
	})

	it('steps to the target over the fade time', async () => {
		const device = fakeDevice('A', 'Kitchen', 50)
		const done = new VolumeFader().fade(asDevice(device), 0, 2)

		await vi.advanceTimersByTimeAsync(2000)
		await done

		const volumes = device.SetVolume.mock.calls.map(([v]) => v as number)
		expect(volumes).toHaveLength(10)
		expect(volumes[0]).toBe(45)
		expect(volumes.at(-1)).toBe(0)
	})

	it('does not finish before the fade time is up', async () => {
		const device = fakeDevice('A', 'Kitchen', 50)
		let finished = false
		const done = new VolumeFader().fade(asDevice(device), 0, 2).then(() => {
			finished = true
		})

		await vi.advanceTimersByTimeAsync(1000)
		expect(finished).toBe(false)
		expect(device.SetVolume).toHaveBeenCalledTimes(5)

		await vi.advanceTimersByTimeAsync(1000)
		await done
		expect(finished).toBe(true)
	})

	it('does nothing when already at the target volume', async () => {
		const device = fakeDevice('A', 'Kitchen', 40)
		await new VolumeFader().fade(asDevice(device), 40, 5)
		expect(device.SetVolume).not.toHaveBeenCalled()
	})

	it('stops a fade in progress when the volume is set directly', async () => {
		const device = fakeDevice('A', 'Kitchen', 50)
		const fader = new VolumeFader()
		const done = fader.fade(asDevice(device), 0, 10)

		await vi.advanceTimersByTimeAsync(600)
		expect(device.SetVolume).toHaveBeenCalledTimes(3)

		await fader.set(asDevice(device), 80)
		await vi.advanceTimersByTimeAsync(10_000)
		await done

		expect(device.SetVolume).toHaveBeenCalledTimes(4)
		expect(device.SetVolume).toHaveBeenLastCalledWith(80)
	})

	it('lets a new fade replace the one in progress', async () => {
		const device = fakeDevice('A', 'Kitchen', 50)
		const fader = new VolumeFader()
		const first = fader.fade(asDevice(device), 0, 10)
		await vi.advanceTimersByTimeAsync(400)

		const second = fader.fade(asDevice(device), 100, 1)
		await vi.advanceTimersByTimeAsync(10_000)
		await Promise.all([first, second])

		expect(device.SetVolume).toHaveBeenLastCalledWith(100)
		// The first fade only got as far as the steps before it was replaced
		const volumes = device.SetVolume.mock.calls.map(([v]) => v as number)
		expect(volumes.filter((v) => v < 50)).toHaveLength(2)
	})

	it('does not step when cancelled while still reading the current volume', async () => {
		const device = fakeDevice('A', 'Kitchen', 50)
		let resolveRead: (value: { CurrentVolume: number }) => void = () => {}
		device.RenderingControlService.GetVolume.mockReturnValue(
			new Promise((resolve) => {
				resolveRead = resolve
			}),
		)
		const fader = new VolumeFader()
		const done = fader.fade(asDevice(device), 0, 5)

		fader.cancel(asDevice(device))
		resolveRead({ CurrentVolume: 50 })
		await vi.advanceTimersByTimeAsync(5000)
		await done

		expect(device.SetVolume).not.toHaveBeenCalled()
	})

	it('fades separate speakers independently', async () => {
		const a = fakeDevice('A', 'Kitchen', 50)
		const b = fakeDevice('B', 'Office', 50)
		const fader = new VolumeFader()
		const doneA = fader.fade(asDevice(a), 0, 2)
		const doneB = fader.fade(asDevice(b), 100, 2)

		await vi.advanceTimersByTimeAsync(2000)
		await Promise.all([doneA, doneB])

		expect(a.SetVolume).toHaveBeenLastCalledWith(0)
		expect(b.SetVolume).toHaveBeenLastCalledWith(100)
	})

	it('reports a failed step and can fade again afterwards', async () => {
		const device = fakeDevice('A', 'Kitchen', 50)
		const fader = new VolumeFader()
		device.SetVolume.mockRejectedValueOnce(new Error('speaker offline'))

		const failing = fader.fade(asDevice(device), 0, 2)
		const assertion = expect(failing).rejects.toThrow('speaker offline')
		await vi.advanceTimersByTimeAsync(2000)
		await assertion

		const retry = fader.fade(asDevice(device), 0, 1)
		await vi.advanceTimersByTimeAsync(1000)
		await retry
		expect(device.SetVolume).toHaveBeenLastCalledWith(0)
	})

	describe('a speaker with a fixed volume', () => {
		const fixedSpeaker = (): ReturnType<typeof fakeDevice> => {
			const device = fakeDevice('A', 'Port', 100)
			device.RenderingControlService.GetOutputFixed.mockResolvedValue({ CurrentFixed: true })
			return device
		}

		it('is not faded, and the reason is given', async () => {
			const device = fixedSpeaker()
			await expect(new VolumeFader().fade(asDevice(device), 20, 5)).rejects.toThrow(
				'Port has a fixed volume, so its volume cannot be changed',
			)
			expect(device.SetVolume).not.toHaveBeenCalled()
		})

		it('is not faded by a change either', async () => {
			const device = fixedSpeaker()
			await expect(new VolumeFader().fadeBy(asDevice(device), -20, 5)).rejects.toThrow('fixed volume')
			expect(device.SetVolume).not.toHaveBeenCalled()
		})

		it('can still be asked again afterwards, without a fade left running', async () => {
			const device = fixedSpeaker()
			const fader = new VolumeFader()
			await expect(fader.fade(asDevice(device), 20, 5)).rejects.toThrow('fixed volume')

			device.RenderingControlService.GetOutputFixed.mockResolvedValue({ CurrentFixed: false })
			const done = fader.fade(asDevice(device), 90, 1)
			await vi.advanceTimersByTimeAsync(1000)
			await done
			expect(device.SetVolume).toHaveBeenLastCalledWith(90)
		})

		it('does not stop a speaker from being faded when it cannot be told whether the volume is fixed', async () => {
			const device = fakeDevice('A', 'Kitchen', 50)
			device.RenderingControlService.GetOutputFixed.mockRejectedValue(new Error('not supported'))
			const done = new VolumeFader().fade(asDevice(device), 40, 1)
			await vi.advanceTimersByTimeAsync(1000)
			await done
			expect(device.SetVolume).toHaveBeenLastCalledWith(40)
		})

		it('still has its volume set straight away when there is no fade time', async () => {
			const device = fixedSpeaker()
			await new VolumeFader().fade(asDevice(device), 20, 0)
			expect(device.SetVolume).toHaveBeenCalledWith(20)
		})
	})

	describe('fadeBy', () => {
		it('adjusts the volume straight away when there is no fade time', async () => {
			const device = fakeDevice('A', 'Kitchen', 50)
			await new VolumeFader().fadeBy(asDevice(device), -10, 0)
			expect(device.SetRelativeVolume).toHaveBeenCalledExactlyOnceWith(-10)
		})

		it('fades to the current volume plus the change', async () => {
			const device = fakeDevice('A', 'Kitchen', 50)
			const done = new VolumeFader().fadeBy(asDevice(device), -20, 3)
			await vi.advanceTimersByTimeAsync(3000)
			await done
			expect(device.SetVolume).toHaveBeenLastCalledWith(30)
		})

		/** Make the next reads of the current volume wait until the test lets them finish */
		const slowReads = (
			device: ReturnType<typeof fakeDevice>,
			count: number,
		): ((index: number, volume: number) => void)[] => {
			const resolvers: ((index: number, volume: number) => void)[] = []
			for (let i = 0; i < count; i++) {
				device.RenderingControlService.GetVolume.mockReturnValueOnce(
					new Promise((resolve) => {
						resolvers.push((_index, volume) => resolve({ CurrentVolume: volume }))
					}),
				)
			}
			return resolvers
		}

		it('is cancelled by a direct volume change made while the current volume is still being read', async () => {
			const device = fakeDevice('A', 'Kitchen', 50)
			const [finishRead] = slowReads(device, 1)
			const fader = new VolumeFader()
			const fading = fader.fadeBy(asDevice(device), -20, 5)

			await fader.set(asDevice(device), 80)
			finishRead(0, 50)
			await vi.advanceTimersByTimeAsync(5000)
			await fading

			expect(device.SetVolume.mock.calls).toEqual([[80]])
		})

		it('lets the latest fade win, even when an earlier one finishes reading the volume later', async () => {
			const device = fakeDevice('A', 'Kitchen', 50)
			const [finishFirst, finishSecond] = slowReads(device, 2)
			const fader = new VolumeFader()
			const first = fader.fadeBy(asDevice(device), -20, 2)
			const second = fader.fadeBy(asDevice(device), +10, 2)

			finishSecond(1, 50)
			await vi.advanceTimersByTimeAsync(0)
			finishFirst(0, 50)
			await vi.advanceTimersByTimeAsync(2000)
			await Promise.all([first, second])

			const volumes = device.SetVolume.mock.calls.map(([v]) => v as number)
			expect(volumes.at(-1)).toBe(60)
			expect(volumes.every((v) => v > 50)).toBe(true)
		})

		it('does not go above 100 or below 0', async () => {
			const loud = fakeDevice('A', 'Kitchen', 90)
			const upDone = new VolumeFader().fadeBy(asDevice(loud), 50, 1)
			await vi.advanceTimersByTimeAsync(1000)
			await upDone
			expect(loud.SetVolume).toHaveBeenLastCalledWith(100)

			const quiet = fakeDevice('B', 'Office', 10)
			const downDone = new VolumeFader().fadeBy(asDevice(quiet), -50, 1)
			await vi.advanceTimersByTimeAsync(1000)
			await downDone
			expect(quiet.SetVolume).toHaveBeenLastCalledWith(0)
		})
	})
})

describe('a volume change made by something else', () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	/** A fade from 50 down to 0 over 10 seconds, which has sent its first three steps */
	async function fadeUnderway() {
		const device = fakeDevice('A', 'Kitchen', 50)
		const fader = new VolumeFader()
		const done = fader.fade(asDevice(device), 0, 10)
		await vi.advanceTimersByTimeAsync(600)
		expect(device.SetVolume.mock.calls.map(([v]) => v)).toEqual([49, 48, 47])
		return { device, fader, done }
	}

	it('stops the fade, so it does not overwrite the change', async () => {
		const { device, fader, done } = await fadeUnderway()

		// Someone moves the volume to 33 in the Sonos app
		fader.noteVolume(asDevice(device), 33)
		await vi.advanceTimersByTimeAsync(10_000)
		await done

		expect(device.SetVolume).toHaveBeenCalledTimes(3)
	})

	it.each([
		['one of its own steps', 48],
		['its latest step', 47],
		['the volume it started from', 50],
	])('is not mistaken for %s coming back as an update from the speaker', async (_name, volume) => {
		const { device, fader, done } = await fadeUnderway()

		fader.noteVolume(asDevice(device), volume)
		await vi.advanceTimersByTimeAsync(10_000)
		await done

		expect(device.SetVolume).toHaveBeenLastCalledWith(0)
	})

	it('leaves the fade of another speaker alone', async () => {
		const { fader, done, device } = await fadeUnderway()
		const other = fakeDevice('B', 'Office', 50)

		fader.noteVolume(asDevice(other), 33)
		await vi.advanceTimersByTimeAsync(10_000)
		await done
		expect(device.SetVolume).toHaveBeenLastCalledWith(0)
	})

	it('does nothing when there is no fade', () => {
		const fader = new VolumeFader()
		expect(() => fader.noteVolume(asDevice(fakeDevice('A')), 33)).not.toThrow()
	})

	it('is ignored while the fade is still reading where to start from', async () => {
		const device = fakeDevice('A', 'Kitchen', 50)
		let finishRead: (value: { CurrentVolume: number }) => void = () => {}
		device.RenderingControlService.GetVolume.mockReturnValueOnce(new Promise((resolve) => (finishRead = resolve)))
		const fader = new VolumeFader()
		const done = fader.fade(asDevice(device), 40, 1)

		fader.noteVolume(asDevice(device), 33)
		finishRead({ CurrentVolume: 50 })
		await vi.advanceTimersByTimeAsync(1000)
		await done

		expect(device.SetVolume).toHaveBeenLastCalledWith(40)
	})

	it('lets a new fade start afterwards', async () => {
		const { device, fader, done } = await fadeUnderway()
		fader.noteVolume(asDevice(device), 33)
		await done

		const again = fader.fade(asDevice(device), 90, 1)
		await vi.advanceTimersByTimeAsync(1000)
		await again
		expect(device.SetVolume).toHaveBeenLastCalledWith(90)
	})
})

describe('cancelAll', () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	it('stops the fades of every speaker', async () => {
		const a = fakeDevice('A', 'Kitchen', 50)
		const b = fakeDevice('B', 'Office', 50)
		const fader = new VolumeFader()
		const doneA = fader.fade(asDevice(a), 0, 10)
		const doneB = fader.fade(asDevice(b), 100, 10)
		await vi.advanceTimersByTimeAsync(600)

		fader.cancelAll()
		const before = [a.SetVolume.mock.calls.length, b.SetVolume.mock.calls.length]
		await vi.advanceTimersByTimeAsync(20_000)
		await Promise.all([doneA, doneB])

		expect([a.SetVolume.mock.calls.length, b.SetVolume.mock.calls.length]).toEqual(before)
	})

	it('does nothing when there are no fades', () => {
		expect(() => new VolumeFader().cancelAll()).not.toThrow()
	})

	it('leaves the fader ready for new fades', async () => {
		const device = fakeDevice('A', 'Kitchen', 50)
		const fader = new VolumeFader()
		const first = fader.fade(asDevice(device), 0, 10)
		await vi.advanceTimersByTimeAsync(400)
		fader.cancelAll()
		await first

		const second = fader.fade(asDevice(device), 90, 1)
		await vi.advanceTimersByTimeAsync(1000)
		await second
		expect(device.SetVolume).toHaveBeenLastCalledWith(90)
	})
})
