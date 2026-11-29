import pngjs from 'pngjs'
import { describe, expect, it, vi } from 'vitest'
import { AlbumArtService } from '../album-art.js'
import { FeedbackId } from '../feedback.js'
import { fakeContext, fakeDevice, runAdvancedFeedback, runFeedback } from './helpers.js'

const check = async (
	device: ReturnType<typeof fakeDevice>,
	id: FeedbackId,
	options: Record<string, unknown> = {},
): Promise<boolean> => runFeedback(fakeContext([device]), id, { device: device.Uuid, ...options })

describe('transport feedbacks', () => {
	const stateOf = (transport: string | undefined): ReturnType<typeof fakeDevice> => {
		const device = fakeDevice('A')
		device.CurrentTransportState = transport
		return device
	}

	it.each([
		['PLAYING', true, false, false],
		['TRANSITIONING', true, false, false],
		['PAUSED_PLAYBACK', false, true, false],
		['STOPPED', false, false, true],
		[undefined, false, false, false],
	])('reports %s as playing %s, paused %s, stopped %s', async (transport, playing, paused, stopped) => {
		const device = stateOf(transport)
		expect(await check(device, FeedbackId.Playing)).toBe(playing)
		expect(await check(device, FeedbackId.Paused)).toBe(paused)
		expect(await check(device, FeedbackId.Stopped)).toBe(stopped)
	})

	it('reports the state of the group coordinator for every member', async () => {
		const coordinator = fakeDevice('A')
		const member = fakeDevice('B')
		member.Coordinator = coordinator
		coordinator.CurrentTransportState = 'PLAYING'
		expect(await runFeedback(fakeContext([coordinator, member]), FeedbackId.Playing, { device: 'B' })).toBe(true)
	})

	it('is false for a speaker which no longer exists', async () => {
		const device = fakeDevice('A')
		device.CurrentTransportState = 'PLAYING'
		expect(await runFeedback(fakeContext([device]), FeedbackId.Playing, { device: 'gone' })).toBe(false)
	})
})

describe('mute feedback', () => {
	it('is true while the speaker is muted', async () => {
		const device = fakeDevice('A')
		device.Muted = true
		expect(await check(device, FeedbackId.Mute)).toBe(true)
		device.Muted = false
		expect(await check(device, FeedbackId.Mute)).toBe(false)
	})
})

describe('volume feedback', () => {
	const volumeIs = (volume: number | undefined): ReturnType<typeof fakeDevice> => {
		const device = fakeDevice('A')
		device.Volume = volume
		return device
	}

	it.each([
		['eq', 50, true],
		['eq', 40, false],
		['gt', 40, true],
		['gt', 50, false],
		['lt', 60, true],
		['lt', 50, false],
	])('compares the volume with %s %s as %s', async (comparitor, volume, expected) => {
		expect(await check(volumeIs(50), FeedbackId.Volume, { comparitor, volume })).toBe(expected)
	})

	it('is false when the volume is not known yet', async () => {
		expect(await check(volumeIs(undefined), FeedbackId.Volume, { comparitor: 'lt', volume: 100 })).toBe(false)
	})

	it('is false when the volume to compare with is not a number', async () => {
		expect(await check(volumeIs(50), FeedbackId.Volume, { comparitor: 'eq', volume: 'loud' })).toBe(false)
	})
})

describe('play mode feedbacks', () => {
	const modeIs = (mode: string): ReturnType<typeof fakeDevice> => {
		const device = fakeDevice('A')
		device.CurrentPlayMode = mode
		return device
	}

	it.each([
		['REPEAT_ALL', 'all', true],
		['REPEAT_ALL', 'one', false],
		['REPEAT_ONE', 'one', true],
		['NORMAL', 'off', true],
	])('reports %s for repeat mode %s as %s', async (playMode, mode, expected) => {
		expect(await check(modeIs(playMode), FeedbackId.Repeat, { mode })).toBe(expected)
	})

	it('reports shuffle', async () => {
		expect(await check(modeIs('SHUFFLE'), FeedbackId.Shuffle)).toBe(true)
		expect(await check(modeIs('REPEAT_ALL'), FeedbackId.Shuffle)).toBe(false)
	})
})

describe('group feedbacks', () => {
	it('knows when a speaker is grouped, and which one coordinates the group', async () => {
		const coordinator = fakeDevice('A')
		const member = fakeDevice('B')
		const alone = fakeDevice('C')
		member.Coordinator = coordinator
		member.IsCoordinator = false
		const ctx = fakeContext([coordinator, member, alone])

		expect(await runFeedback(ctx, FeedbackId.Grouped, { device: 'A' })).toBe(true)
		expect(await runFeedback(ctx, FeedbackId.Grouped, { device: 'B' })).toBe(true)
		expect(await runFeedback(ctx, FeedbackId.Grouped, { device: 'C' })).toBe(false)

		expect(await runFeedback(ctx, FeedbackId.Coordinator, { device: 'A' })).toBe(true)
		expect(await runFeedback(ctx, FeedbackId.Coordinator, { device: 'B' })).toBe(false)
	})
})

describe('album art feedback', () => {
	const ART_URL = 'http://192.168.1.20:1400/getaa?u=song'

	const cover = (): Buffer => {
		const file = new pngjs.PNG({ width: 4, height: 4 })
		for (let i = 0; i < 16; i++) file.data.set([10, 20, 30, 255], i * 4)
		return pngjs.PNG.sync.write(file)
	}

	/** A speaker playing a track with the given album art address */
	const playing = (artUrl: string | undefined, download = vi.fn().mockResolvedValue(cover())) => {
		const device = fakeDevice('A', 'Kitchen')
		const ctx = fakeContext([device], { art: new AlbumArtService(download, { trustedHosts: () => ['192.168.1.20'] }) })
		ctx.state.setTrack('A', { Title: 'Song', AlbumArtUri: artUrl })
		return { ctx, device, download }
	}

	it('draws the cover of the current track over the whole button', async () => {
		const { ctx } = playing(ART_URL)
		const result = await runAdvancedFeedback(ctx, FeedbackId.AlbumArt, { device: 'A' }, { width: 72, height: 58 })

		expect(result.imageBufferEncoding).toEqual({ pixelFormat: 'RGBA' })
		expect(result.imageBufferPosition).toEqual({ x: 0, y: 0, width: 72, height: 58 })
		const pixels = Buffer.from(result.imageBuffer ?? '', 'base64')
		expect(pixels).toHaveLength(72 * 58 * 4)
		expect(Array.from(pixels.subarray(0, 4))).toEqual([10, 20, 30, 255])
	})

	it('matches the size of the button, which differs between controls', async () => {
		const { ctx } = playing(ART_URL)
		const result = await runAdvancedFeedback(ctx, FeedbackId.AlbumArt, { device: 'A' }, { width: 100, height: 100 })
		expect(Buffer.from(result.imageBuffer ?? '', 'base64')).toHaveLength(100 * 100 * 4)
	})

	it('leaves the button as it was when nothing is playing with art', async () => {
		const { ctx, download } = playing(undefined)
		expect(await runAdvancedFeedback(ctx, FeedbackId.AlbumArt, { device: 'A' })).toEqual({})
		expect(download).not.toHaveBeenCalled()
	})

	it('leaves the button as it was when the cover cannot be loaded', async () => {
		const { ctx } = playing(ART_URL, vi.fn().mockRejectedValue(new Error('offline')))
		expect(await runAdvancedFeedback(ctx, FeedbackId.AlbumArt, { device: 'A' })).toEqual({})
	})

	it('leaves the button as it was for a speaker which no longer exists', async () => {
		const { ctx } = playing(ART_URL)
		expect(await runAdvancedFeedback(ctx, FeedbackId.AlbumArt, { device: 'gone' })).toEqual({})
	})

	it('leaves the button as it was on a control which cannot show an image', async () => {
		const { ctx, download } = playing(ART_URL)
		expect(await runAdvancedFeedback(ctx, FeedbackId.AlbumArt, { device: 'A' }, null)).toEqual({})
		expect(download).not.toHaveBeenCalled()
	})

	it('shows the cover of the group for every speaker in it', async () => {
		const coordinator = fakeDevice('A', 'Kitchen')
		const member = fakeDevice('B', 'Office')
		member.Coordinator = coordinator
		const ctx = fakeContext([coordinator, member], {
			art: new AlbumArtService(async () => cover(), { trustedHosts: () => ['192.168.1.20'] }),
		})
		ctx.state.setTrack('A', { AlbumArtUri: ART_URL })

		const result = await runAdvancedFeedback(ctx, FeedbackId.AlbumArt, { device: 'B' })
		expect(result.imageBuffer).toBeDefined()
	})
})
