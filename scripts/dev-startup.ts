export type DevelopmentMode = 'web'

export interface InitialDevelopmentServices<WebServer> {
  startRuntime: (webServer?: WebServer) => Promise<void>
  startWeb: () => Promise<WebServer>
}

/** Start initial development services in dependency order for the selected host. */
export async function startInitialDevelopmentServices<WebServer>(
  _mode: DevelopmentMode,
  services: InitialDevelopmentServices<WebServer>,
): Promise<WebServer> {
  await services.startRuntime()
  return services.startWeb()
}
