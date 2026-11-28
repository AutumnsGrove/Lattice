import { describe, expect, it } from "vitest";
import { LoomDO } from "./base.js";
import type { LoomConfig, LoomRoute } from "./types.js";
import { createMockDOState } from "./test-utils.js";

/**
 * The alarm lifecycle, which is the one entry point nobody watches.
 *
 * A Durable Object alarm almost always runs on a **cold** instance: the request
 * that scheduled it is long gone and the isolate has been evicted. Gen2 DOs
 * (`blockOnInit: false`) do not initialise in the constructor, so without a lazy
 * init here, `state_data` was null for every alarm — handlers either bailed
 * silently or touched tables the schema had never created.
 *
 * That is #1742 in one paragraph: six exports, six rows at `progress: 0`.
 */

interface State {
	count: number;
}

class ColdDO extends LoomDO<State, Record<string, never>> {
	alarmState: State | null | undefined = undefined;
	alarmRuns = 0;
	messageState: State | null | undefined = undefined;

	config(): LoomConfig {
		return { name: "ColdDO", blockOnInit: false };
	}

	routes(): LoomRoute[] {
		return [];
	}

	protected async loadState(): Promise<State | null> {
		return { count: 41 };
	}

	protected async persistState(): Promise<void> {}

	protected async onAlarm(): Promise<void> {
		this.alarmRuns += 1;
		this.alarmState = this.state_data;
	}

	protected async onWebSocketMessage(): Promise<void> {
		this.messageState = this.state_data;
	}
}

class WarmDO extends ColdDO {
	config(): LoomConfig {
		return { name: "WarmDO", blockOnInit: true };
	}
}

/** The shape every scenario needs: a DO built on the mock state. */
function build<T extends ColdDO>(
	Ctor: new (state: DurableObjectState, env: Record<string, never>) => T,
) {
	const state = createMockDOState("cold-instance");
	const instance = new Ctor(state, {});
	return { state, instance };
}

describe("LoomDO alarm initialisation", () => {
	it("loads state on a cold alarm for a blockOnInit:false DO", async () => {
		const { instance } = build(ColdDO);

		await instance.alarm();

		expect(instance.alarmRuns).toBe(1);
		// Before the fix this was null and the handler's own guard returned early.
		expect(instance.alarmState).toEqual({ count: 41 });
	});

	it("still initialises for a blockOnInit:true DO", async () => {
		const { instance } = build(WarmDO);

		await instance.alarm();

		expect(instance.alarmState).toEqual({ count: 41 });
	});

	it("initialises before a hibernated socket delivers a message", async () => {
		const { instance } = build(ColdDO);

		await instance.webSocketMessage({} as WebSocket, "hello");

		expect(instance.messageState).toEqual({ count: 41 });
	});

	it("loads state once across repeated alarms", async () => {
		let loads = 0;
		const instance = new (class extends ColdDO {
			protected async loadState(): Promise<State | null> {
				loads += 1;
				return { count: 41 };
			}
		})(createMockDOState("cold-instance"), {});

		await instance.alarm();
		await instance.alarm();

		expect(instance.alarmRuns).toBe(2);
		expect(loads).toBe(1); // initialised once, reused after
	});

	it("swallows a throwing alarm handler instead of failing the DO", async () => {
		const { instance } = build(
			class extends ColdDO {
				protected async onAlarm(): Promise<void> {
					throw new Error("handler blew up");
				}
			},
		);

		await expect(instance.alarm()).resolves.toBeUndefined();
	});
});
