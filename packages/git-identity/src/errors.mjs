/** A caller-safe failure the backend returns as a plugin error. */
export class PluginError extends Error {
  constructor(code, message) {
    super(message);
    this.code = `wyrd.git-identity/${code}`;
  }
}
