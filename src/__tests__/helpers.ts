import { vi, type Mock } from 'vitest'
import type { SonosDevice, SonosManager } from '@svrooij/sonos'
import { ActionId, GetActionsList } from '../actions.js'
import { AlbumArtService } from '../album-art.js'
import { DeviceStateStore } from '../device-state.js'
import { FeedbackId, GetFeedbacksList } from '../feedback.js'
import { ProgressViewStore } from '../progress-view.js'
import type { SonosContext } from '../sonos-context.js'
import { VolumeFader } from '../volume-fade.js'

/** The parts of a speaker which are read from its group coordinator */
interface FakeCoordinator {
	Uuid: string
	CurrentTransportState?: string
	CurrentTrackUri?: string
	CurrentPlayMode?: string
}

/** A stand-in for a Sonos speaker with just what the module uses. Every call is recorded by a mock. */
export interface FakeDevice extends FakeCoordinator {
	Name: string
	GroupName: string
	IsCoordinator: boolean
	Volume: number | undefined
	Muted: boolean | undefined
	SetVolume: Mock
	SetRelativeVolume: Mock
	SetAVTransportURI: Mock
	Play: Mock
	AVTransportService: { SetAVTransportURI: Mock }
	RenderingControlService: { GetVolume: Mock; GetOutputFixed: Mock }
	Coordinator: FakeCoordinator
}

export function fakeDevice(uuid: string, name: string = uuid, volume = 50): FakeDevice {
	const device: FakeDevice = {
		Uuid: uuid,
		Name: name,
		GroupName: name,
		IsCoordinator: true,
		Volume: volume,
		Muted: false,
		SetVolume: vi.fn().mockResolvedValue(undefined),
		SetRelativeVolume: vi.fn().mockResolvedValue(undefined),
		SetAVTransportURI: vi.fn().mockResolvedValue(undefined),
		Play: vi.fn().mockResolvedValue(undefined),
		AVTransportService: { SetAVTransportURI: vi.fn().mockResolvedValue(undefined) },
		RenderingControlService: {
			GetVolume: vi.fn().mockResolvedValue({ CurrentVolume: volume }),
			GetOutputFixed: vi.fn().mockResolvedValue({ CurrentFixed: false }),
		},
		// A speaker is its own coordinator unless it is put in another speaker's group
		Coordinator: { Uuid: uuid },
	}
	device.Coordinator = device
	return device
}

export const asDevice = (device: FakeDevice): SonosDevice => device as unknown as SonosDevice

export function fakeManager(devices: FakeDevice[]): SonosManager {
	return { Devices: devices } as unknown as SonosManager
}

export function fakeContext(devices: FakeDevice[], overrides: Partial<SonosContext> = {}): SonosContext {
	return {
		manager: fakeManager(devices),
		state: new DeviceStateStore(),
		controlOnly: undefined,
		fader: new VolumeFader(),
		progressView: new ProgressViewStore(),
		redrawProgress: vi.fn(),
		// Tests never use the network, so there is no art unless a test provides it
		art: new AlbumArtService(async () => {
			throw new Error('no network in tests')
		}),
		favourites: [],
		radioStations: [],
		alarms: [],
		refresh: vi.fn().mockResolvedValue(undefined),
		...overrides,
	}
}

/** Add mocked methods to a fake speaker, for the parts of the Sonos API a test needs */
export function withMocks<T extends object>(device: FakeDevice, extras: T): FakeDevice & T {
	return Object.assign(device, extras)
}

/** Run an action the way Companion does when a button is pressed */
export async function runAction(ctx: SonosContext, id: ActionId, options: Record<string, unknown>): Promise<void> {
	const definition = GetActionsList(ctx)[id]
	if (!definition) throw new Error(`No action ${id}`)
	await definition.callback({ id: 'test', actionId: id, controlId: 'test', options } as never, {} as never)
}

/** Evaluate a feedback the way Companion does when it redraws a button */
export async function runFeedback(
	ctx: SonosContext,
	id: FeedbackId,
	options: Record<string, unknown>,
): Promise<boolean> {
	const definition = GetFeedbacksList(ctx)[id]
	if (!definition) throw new Error(`No feedback ${id}`)
	return await definition.callback({ id: 'test', feedbackId: id, controlId: 'test', options } as never, {} as never)
}

/** What an advanced feedback gives back, such as an image for the button */
export interface AdvancedResult {
	png64?: string
	pngalignment?: string
	text?: string
	imageBuffer?: string
	imageBufferEncoding?: { pixelFormat: string }
	imageBufferPosition?: { x: number; y: number; width: number; height: number }
}

/** Evaluate an advanced feedback for a button which can show an image of the given size */
export async function runAdvancedFeedback(
	ctx: SonosContext,
	id: FeedbackId,
	options: Record<string, unknown>,
	// null is a control which cannot show an image, and does not say how big one should be
	image: { width: number; height: number } | null = { width: 72, height: 58 },
): Promise<AdvancedResult> {
	const definition = GetFeedbacksList(ctx)[id]
	if (!definition) throw new Error(`No feedback ${id}`)
	return (await definition.callback(
		{ id: 'test', feedbackId: id, controlId: 'test', options, image: image ?? undefined } as never,
		{} as never,
	)) as AdvancedResult
}
