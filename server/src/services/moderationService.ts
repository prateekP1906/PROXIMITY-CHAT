import {
  RegExpMatcher,
  TextCensor,
  englishDataset,
  englishRecommendedTransformers,
} from 'obscenity';

const matcher = new RegExpMatcher({
  ...englishDataset.build(),
  ...englishRecommendedTransformers,
});

const censor = new TextCensor();

export function censorText(input: string): string {
  const matches = matcher.getAllMatches(input);
  if (matches.length === 0) {
    return input;
  }
  return censor.applyTo(input, matches);
}
