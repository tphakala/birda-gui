import logoBirdnet from '../../assets/logo-birdnet.png';
import logoGoogle from '../../assets/logo-google.png';
import logoJyu from '../../assets/logo-jyu.jpeg';

const LOGOS: [prefix: string, logo: string][] = [
  ['birdnet', logoBirdnet],
  ['perch', logoGoogle],
  ['bsg', logoJyu],
];

/** The logo of the project behind a model family, by registry id. */
export const familyLogo = (id: string): string | undefined => LOGOS.find(([prefix]) => id.startsWith(prefix))?.[1];
