export const SUBTITLE_PLATFORM_DEFINITIONS = Object.freeze([
  {
    platform: 'netflix',
    provider: 'netflix',
    hosts: ['netflix.com'],
    stageSelectors: ['.watch-video', '.VideoContainer'],
    nativeCaptionSelectors: ['.player-timedtext'],
    controlMountSelectors: [],
  },
  {
    platform: 'primevideo',
    provider: 'primevideo',
    hosts: ['primevideo.com'],
    stageSelectors: ['.webPlayerUIContainer'],
    nativeCaptionSelectors: ['.atvwebplayersdk-captions-text'],
    controlMountSelectors: [],
  },
  {
    platform: 'disneyplus',
    provider: 'disneyplus',
    hosts: ['disneyplus.com'],
    stageSelectors: ['.btm-media-client-element'],
    nativeCaptionSelectors: ['.hive-subtitle-renderer-line'],
    controlMountSelectors: [],
  },
  {
    platform: 'vimeo',
    provider: 'vimeo',
    hosts: ['vimeo.com'],
    stageSelectors: ['.vp-player'],
    nativeCaptionSelectors: ['.vp-captions'],
    controlMountSelectors: [],
  },
  {
    platform: 'ted',
    provider: 'ted',
    hosts: ['ted.com'],
    stageSelectors: ['.video-player'],
    nativeCaptionSelectors: ['.vjs-text-track-display'],
    controlMountSelectors: [],
  },
  {
    platform: 'coursera',
    provider: 'coursera',
    hosts: ['coursera.org'],
    stageSelectors: ['.rc-VideoPlayer'],
    nativeCaptionSelectors: ['.vjs-text-track-display'],
    controlMountSelectors: [],
  },
  {
    platform: 'udemy',
    provider: 'udemy',
    hosts: ['udemy.com'],
    stageSelectors: ['.video-player--container'],
    nativeCaptionSelectors: ['[data-purpose="captions-cue-text"]'],
    controlMountSelectors: [],
  },
  {
    platform: 'khanacademy',
    provider: 'khanacademy',
    hosts: ['khanacademy.org'],
    stageSelectors: ['.video-player'],
    nativeCaptionSelectors: ['.vjs-text-track-display'],
    controlMountSelectors: [],
  },
].map((definition) => Object.freeze({
  ...definition,
  hosts: Object.freeze(definition.hosts),
  stageSelectors: Object.freeze(definition.stageSelectors),
  nativeCaptionSelectors: Object.freeze(definition.nativeCaptionSelectors),
  controlMountSelectors: Object.freeze(definition.controlMountSelectors),
})));

export function subtitlePlatformForHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return SUBTITLE_PLATFORM_DEFINITIONS.find(({ hosts }) =>
    hosts.some((domain) => host === domain || host.endsWith(`.${domain}`)),
  ) || null;
}

export function subtitleNativeCaptionSelectors(platform) {
  return SUBTITLE_PLATFORM_DEFINITIONS.find((definition) => definition.platform === platform)
    ?.nativeCaptionSelectors || [];
}
