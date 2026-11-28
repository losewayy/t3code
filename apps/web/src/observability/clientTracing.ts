/** This local build never exports client spans; startup does no tracing work. */
export function configureClientTracing(): Promise<void> {
  return Promise.resolve();
}
