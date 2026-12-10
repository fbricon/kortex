/**********************************************************************
 * Copyright (C) 2026 Red Hat, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * SPDX-License-Identifier: Apache-2.0
 ***********************************************************************/

import { type Writable, writable } from 'svelte/store';

import { EventStore, type EventStoreInfo } from '/@/stores/event-store';

const windowEvents = ['remote-access-update'];
const windowListeners = ['extensions-already-started'];

/**
 * Whether an installed remote-access provider can act right now.
 * Gates the wizard checkbox and the details' enable action only (R1, R2, R9).
 */
export const remoteAccessAvailable: Writable<boolean> = writable(false);

async function readRemoteAccessAvailable(): Promise<boolean> {
  try {
    return await window.isRemoteAccessAvailable();
  } catch (err: unknown) {
    console.error('Failed to read remote access availability', err);
    return false;
  }
}

export const remoteAccessAvailabilityEventStore: EventStoreInfo = new EventStore<boolean>(
  'remote-access-availability',
  remoteAccessAvailable,
  async (): Promise<boolean> => true,
  windowEvents,
  windowListeners,
  readRemoteAccessAvailable,
).setup();

/** Re-reads availability, for example after a test or an action changed the registered connection. */
export async function refreshRemoteAccessAvailability(): Promise<void> {
  await remoteAccessAvailabilityEventStore.fetch();
}
