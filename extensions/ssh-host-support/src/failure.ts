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

/**
 * Reports a failure to the user, naming what failed and why (R16). Reporting
 * never fails itself: a failed report is logged, because the alternative is an
 * unhandled rejection on top of the original problem.
 */
export type FailureReporter = (message: string) => Promise<void>;

/** Message of an unknown rejection, for a report. */
export function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
