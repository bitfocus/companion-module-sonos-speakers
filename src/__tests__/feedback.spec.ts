import pngjs from 'pngjs'
import { describe, expect, it, vi } from 'vitest'
import { AlbumArtService, DIMMED_BRIGHTNESS } from '../album-art.js'
import { combineRgb } from '@companion-module/base'
import { decodeImage } from '../image.js'
import { barLayout } from '../progress-bar.js'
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
	const SPEAKER = ['192.168.1.20']

	const cover = (): Buffer => {
		const file = new pngjs.PNG({ width: 4, height: 4 })
		for (let i = 0; i < 16; i++) file.data.set([10, 20, 30, 255], i * 4)
		return pngjs.PNG.sync.write(file)
	}

	/** A speaker in the given playback state, playing a track with the given album art address */
	const speaker = (
		artUrl: string | undefined,
		transport: string | undefined = 'PLAYING',
		download = vi.fn().mockResolvedValue(cover()),
	) => {
		const device = fakeDevice('A', 'Kitchen')
		device.CurrentTransportState = transport
		const ctx = fakeContext([device], { art: new AlbumArtService(download, { trustedHosts: () => SPEAKER }) })
		ctx.state.setTrack('A', { Title: 'Song', AlbumArtUri: artUrl })
		return { ctx, device, download }
	}

	const draw = async (
		ctx: ReturnType<typeof fakeContext>,
		options: Record<string, unknown> = {},
		image: { width: number; height: number } | null = { width: 72, height: 58 },
	) => runAdvancedFeedback(ctx, FeedbackId.AlbumArt, { device: 'A', ...options }, image)

	const picture = (result: { png64?: string }): ReturnType<typeof decodeImage> =>
		decodeImage(Buffer.from(result.png64 ?? '', 'base64'))

	const firstPixel = (result: { png64?: string }): number[] => Array.from(picture(result)?.data.subarray(0, 4) ?? [])

	it('is the picture of the button, which Companion draws behind its text', async () => {
		const { ctx } = speaker(ART_URL)
		const result = await draw(ctx)

		expect(picture(result)).toMatchObject({ width: 72, height: 58 })
		expect(firstPixel(result)).toEqual([10, 20, 30, 255])
		expect(result.pngalignment).toBe('center:center')
		expect(result).not.toHaveProperty('imageBuffer')
	})

	it('matches the size of the button, which differs between controls', async () => {
		const { ctx } = speaker(ART_URL)
		expect(picture(await draw(ctx, {}, { width: 100, height: 100 }))).toMatchObject({ width: 100, height: 100 })
	})

	it('uses the usual button size on a control which does not say how big its pictures are', async () => {
		const { ctx } = speaker(ART_URL)
		expect(picture(await draw(ctx, {}, null))).toMatchObject({ width: 72, height: 58 })
	})

	describe('dimming', () => {
		const dimmed = [
			Math.round(10 * DIMMED_BRIGHTNESS),
			Math.round(20 * DIMMED_BRIGHTNESS),
			Math.round(30 * DIMMED_BRIGHTNESS),
			255,
		]

		it.each(['PAUSED_PLAYBACK', 'STOPPED'])('darkens the cover while the speaker is %s', async (transport) => {
			const { ctx } = speaker(ART_URL, transport)
			expect(firstPixel(await draw(ctx))).toEqual(dimmed)
		})

		it.each(['PLAYING', 'TRANSITIONING', undefined])(
			'keeps the cover bright while the state is %s',
			async (transport) => {
				const { ctx } = speaker(ART_URL, transport)
				expect(firstPixel(await draw(ctx))).toEqual([10, 20, 30, 255])
			},
		)

		it('can be turned off', async () => {
			const { ctx } = speaker(ART_URL, 'PAUSED_PLAYBACK')
			expect(firstPixel(await draw(ctx, { dim: false }))).toEqual([10, 20, 30, 255])
		})

		it('is on when the option is on', async () => {
			const { ctx } = speaker(ART_URL, 'STOPPED')
			expect(firstPixel(await draw(ctx, { dim: true }))).toEqual(dimmed)
		})
	})

	describe('when there is no cover to show', () => {
		it('leaves the button as it was, as it is not the feedback which sets its text', async () => {
			const { ctx, download } = speaker(undefined)
			expect(await draw(ctx)).toEqual({})
			expect(download).not.toHaveBeenCalled()
		})

		it('leaves the button as it was when the cover cannot be loaded', async () => {
			const { ctx } = speaker(ART_URL, 'PLAYING', vi.fn().mockRejectedValue(new Error('offline')))
			expect(await draw(ctx)).toEqual({})
		})

		it('can show the name of the speaker instead, so the button is not blank', async () => {
			const none = speaker(undefined)
			expect(await draw(none.ctx, { name_without_art: true })).toEqual({ text: 'Kitchen' })

			const failing = speaker(ART_URL, 'PLAYING', vi.fn().mockRejectedValue(new Error('offline')))
			expect(await draw(failing.ctx, { name_without_art: true })).toEqual({ text: 'Kitchen' })
		})

		it('does not show the name when there is a cover', async () => {
			const { ctx } = speaker(ART_URL)
			expect(await draw(ctx, { name_without_art: true })).not.toHaveProperty('text')
		})
	})

	it('leaves the button as it was for a speaker which no longer exists', async () => {
		const { ctx } = speaker(ART_URL)
		expect(await draw(ctx, { device: 'gone', name_without_art: true })).toEqual({})
	})

	it('shows the cover of the group for every speaker in it', async () => {
		const coordinator = fakeDevice('A', 'Kitchen')
		const member = fakeDevice('B', 'Office')
		member.Coordinator = coordinator
		coordinator.CurrentTransportState = 'PAUSED_PLAYBACK'
		const ctx = fakeContext([coordinator, member], {
			art: new AlbumArtService(async () => cover(), { trustedHosts: () => SPEAKER }),
		})
		ctx.state.setTrack('A', { AlbumArtUri: ART_URL })

		// The cover and the playback state both belong to the group
		const result = await runAdvancedFeedback(ctx, FeedbackId.AlbumArt, { device: 'B' })
		expect(firstPixel(result)).toEqual([4, 8, 12, 255])
	})
})

describe('track progress feedback', () => {
	const FILL = combineRgb(0, 200, 0)
	const TRACK = combineRgb(60, 60, 60)
	const layout = barLayout(72, 58)
	const middle = layout.y + Math.floor(layout.height / 2)

	/** A paused speaker, so that the position stays where it is, a quarter of the way through a 4 minute track */
	const paused = (position = 60, duration = 240) => {
		const device = fakeDevice('A', 'Kitchen')
		device.CurrentTransportState = 'PAUSED_PLAYBACK'
		const ctx = fakeContext([device])
		ctx.state.setPosition('A', position, duration)
		return ctx
	}

	const draw = async (
		ctx: ReturnType<typeof fakeContext>,
		options: Record<string, unknown> = {},
		image: { width: number; height: number } | null = { width: 72, height: 58 },
	) =>
		runAdvancedFeedback(
			ctx,
			FeedbackId.Progress,
			{ device: 'A', fill: FILL, track: TRACK, show_time: true, ...options },
			image,
		)

	const at = (result: { png64?: string }, x: number, y: number): number[] => {
		const picture = decodeImage(Buffer.from(result.png64 ?? '', 'base64'))
		const width = picture?.width ?? 0
		return Array.from(picture?.data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4) ?? [])
	}

	it('is a picture of a bar, which Companion draws behind the text of the button', async () => {
		const result = await draw(paused())
		const picture = decodeImage(Buffer.from(result.png64 ?? '', 'base64'))

		expect(picture).toMatchObject({ width: 72, height: 58 })
		expect(result.pngalignment).toBe('center:center')
	})

	it('fills the bar as far as the track has got, with the colours chosen', async () => {
		const result = await draw(paused())
		const filledTo = layout.x + Math.round(layout.width * 0.25)

		expect(at(result, layout.x, middle)).toEqual([0, 200, 0, 255])
		expect(at(result, filledTo - 1, middle)).toEqual([0, 200, 0, 255])
		expect(at(result, filledTo, middle)).toEqual([60, 60, 60, 255])
		expect(at(result, layout.x + layout.width - 1, middle)).toEqual([60, 60, 60, 255])
	})

	it('shows the time left as the text of the button', async () => {
		expect((await draw(paused())).text).toBe('-3:00')
	})

	describe('what the text shows', () => {
		it('follows the view chosen with the button, which starts as the time left', async () => {
			const ctx = paused()
			expect((await draw(ctx)).text).toBe('-3:00')

			ctx.progressView.cycle('A')
			expect((await draw(ctx)).text).toBe('1:00')
			ctx.progressView.cycle('A')
			expect((await draw(ctx)).text).toBe('4:00')
			ctx.progressView.cycle('A')
			expect((await draw(ctx)).text).toBe('25%')
			ctx.progressView.cycle('A')
			expect((await draw(ctx)).text).toBe('-3:00')
		})

		it('follows the view chosen with the button when the option is missing, as on buttons made before it existed', async () => {
			const ctx = paused()
			ctx.progressView.cycle('A')
			expect((await draw(ctx, { view: undefined })).text).toBe('1:00')
		})

		it.each([
			['remaining', '-3:00'],
			['elapsed', '1:00'],
			['duration', '4:00'],
			['percent', '25%'],
		])('always shows the %s, whatever the button has been set to, when it is set to', async (view, expected) => {
			const ctx = paused()
			ctx.progressView.cycle('A')
			expect((await draw(ctx, { view })).text).toBe(expected)
		})

		it('keeps to the view of its own speaker', async () => {
			const kitchen = fakeDevice('A', 'Kitchen')
			const office = fakeDevice('B', 'Office')
			for (const device of [kitchen, office]) device.CurrentTransportState = 'PAUSED_PLAYBACK'
			const ctx = fakeContext([kitchen, office])
			ctx.state.setPosition('A', 60, 240)
			ctx.state.setPosition('B', 60, 240)
			ctx.progressView.cycle('B')

			expect((await draw(ctx, { device: 'A' })).text).toBe('-3:00')
			expect((await draw(ctx, { device: 'B' })).text).toBe('1:00')
		})

		it.each(['remaining', 'elapsed', 'duration', 'percent'])(
			'shows dashes for the %s when there is no length',
			async (view) => {
				expect((await draw(paused(30, 0), { view })).text).toBe('--:--')
			},
		)

		it('leaves the text alone for any view when it was asked not to show it', async () => {
			expect(await draw(paused(), { view: 'percent', show_time: false })).not.toHaveProperty('text')
		})
	})

	it('can leave the text of the button alone', async () => {
		expect(await draw(paused(), { show_time: false })).not.toHaveProperty('text')
	})

	it('draws a bar of any size the button asks for', async () => {
		const picture = decodeImage(
			Buffer.from((await draw(paused(), {}, { width: 100, height: 100 })).png64 ?? '', 'base64'),
		)
		expect(picture).toMatchObject({ width: 100, height: 100 })
	})

	it('uses the usual button size on a control which does not say how big its pictures are', async () => {
		const picture = decodeImage(Buffer.from((await draw(paused(), {}, null)).png64 ?? '', 'base64'))
		expect(picture).toMatchObject({ width: 72, height: 58 })
	})

	it('has colours of its own, for buttons made before they could be chosen', async () => {
		const result = await draw(paused(), { fill: undefined, track: undefined })
		expect(at(result, layout.x, middle)).not.toEqual(at(result, layout.x + layout.width - 1, middle))
	})

	describe('when the length of the track is not known', () => {
		it('shows an empty bar and dashes for the time, so it is clear there is nothing to show', async () => {
			const result = await draw(paused(30, 0))

			expect(at(result, layout.x, middle)).toEqual([60, 60, 60, 255])
			expect(result.text).toBe('--:--')
		})

		it('shows the same when no position has been read at all', async () => {
			const device = fakeDevice('A', 'Kitchen')
			const result = await draw(fakeContext([device]))

			expect(at(result, layout.x, middle)).toEqual([60, 60, 60, 255])
			expect(result.text).toBe('--:--')
		})

		it('does not set the text when it was asked not to', async () => {
			expect(await draw(paused(30, 0), { show_time: false })).not.toHaveProperty('text')
		})
	})

	it('leaves the button as it was for a speaker which no longer exists', async () => {
		expect(await draw(paused(), { device: 'gone' })).toEqual({})
	})

	it('shows the progress of the group for every speaker in it', async () => {
		const coordinator = fakeDevice('A', 'Kitchen')
		const member = fakeDevice('B', 'Office')
		member.Coordinator = coordinator
		coordinator.CurrentTransportState = 'PAUSED_PLAYBACK'
		const ctx = fakeContext([coordinator, member])
		ctx.state.setPosition('A', 120, 240)

		expect((await draw(ctx, { device: 'B' })).text).toBe('-2:00')
	})
})

describe('track information feedback', () => {
	const playing = (track: { Title?: string; Artist?: string; Album?: string } | undefined) => {
		const device = fakeDevice('A', 'Kitchen')
		const ctx = fakeContext([device])
		ctx.state.setTrack('A', track)
		return ctx
	}

	const show = async (ctx: ReturnType<typeof fakeContext>, mode?: string, device = 'A') =>
		runAdvancedFeedback(ctx, FeedbackId.TrackInfo, { device, ...(mode ? { show: mode } : {}) })

	const TRACK = { Title: 'Wintuk', Artist: 'Cirque du Soleil', Album: 'Wintuk (Original Soundtrack)' }

	it.each([
		['track_album', 'Wintuk\nWintuk (Original Soundtrack)'],
		['track_artist', 'Wintuk\nCirque du Soleil'],
		['track', 'Wintuk'],
		['album', 'Wintuk (Original Soundtrack)'],
		['artist', 'Cirque du Soleil'],
	])('shows %s as the text of the button', async (mode, expected) => {
		expect(await show(playing(TRACK), mode)).toEqual({ text: expected })
	})

	it('shows the track and album when the option is missing, as on buttons made before it existed', async () => {
		expect((await show(playing(TRACK))).text).toBe('Wintuk\nWintuk (Original Soundtrack)')
	})

	it('shows the line which is there when the other is missing', async () => {
		expect((await show(playing({ Title: 'Single' }), 'track_album')).text).toBe('Single')
		expect((await show(playing({ Album: 'Only an album' }), 'track_album')).text).toBe('Only an album')
		expect((await show(playing({ Title: 'Song' }), 'track_artist')).text).toBe('Song')
	})

	it('ignores parts which are empty', async () => {
		expect((await show(playing({ Title: 'Song', Album: '' }), 'track_album')).text).toBe('Song')
	})

	it.each(['track_album', 'track_artist', 'track', 'album', 'artist'])(
		'shows the name of the speaker for %s when nothing is known about the track, so the button is not blank',
		async (mode) => {
			expect((await show(playing(undefined), mode)).text).toBe('Kitchen')
			expect((await show(playing({}), mode)).text).toBe('Kitchen')
		},
	)

	it('shows the track of the group for every speaker in it', async () => {
		const coordinator = fakeDevice('A', 'Kitchen')
		const member = fakeDevice('B', 'Office')
		member.Coordinator = coordinator
		const ctx = fakeContext([coordinator, member])
		ctx.state.setTrack('A', TRACK)

		expect((await show(ctx, 'track', 'B')).text).toBe('Wintuk')
	})

	it('leaves the button as it was for a speaker which no longer exists', async () => {
		expect(await show(playing(TRACK), 'track', 'gone')).toEqual({})
	})
})
