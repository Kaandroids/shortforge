import { Button, Group, Paper, Text, Textarea, Title } from '@mantine/core';
import { useState } from 'react';
import type { LinkBody } from '../../shared/links.js';
import { t } from '../../shared/strings.js';

export const TWEET_LIMIT = 280;

/** What the box needs of a link: the public statistics page has no more of it. */
export type ShareableLink = Pick<LinkBody, 'title' | 'url' | 'shortUrl'>;

/** The tweet text a link starts with: its title, or else its long URL, then the short URL. */
export function defaultTweetText(link: ShareableLink): string {
  return `${link.title ?? link.url} ${link.shortUrl}`;
}

/** Characters as people count them: code points, not UTF-16 units. */
export function countCodePoints(text: string): number {
  return Array.from(text).length;
}

export function twitterUrl(text: string): string {
  return `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`;
}

export function facebookUrl(shortUrl: string): string {
  return `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shortUrl)}`;
}

/**
 * The share box: an editable tweet text with a counter, and plain links to Twitter and Facebook.
 * They are anchors, so nothing is requested from those sites before a click.
 */
export function ShareBox({ link }: { link: ShareableLink }) {
  const [text, setText] = useState(() => defaultTweetText(link));
  const count = countCodePoints(text);
  const over = count > TWEET_LIMIT;
  return (
    <Paper withBorder p="md" mb="md" id="share" component="section" aria-labelledby="share-heading">
      <Title order={2} fz="lg" mb="sm" id="share-heading">
        {t('web.linkDetail.shareHeading')}
      </Title>
      <Textarea
        label={t('web.linkDetail.tweetText')}
        value={text}
        onChange={(event) => {
          setText(event.currentTarget.value);
        }}
        rows={3}
        aria-describedby="tweet-counter"
      />
      <Text id="tweet-counter" size="xs" c={over ? 'red.9' : 'dimmed'} mt={4} mb="sm">
        {t(over ? 'web.linkDetail.counterOver' : 'web.linkDetail.counter', { count })}
      </Text>
      <Group gap="sm">
        <Button
          component="a"
          variant="outline"
          href={twitterUrl(text)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('web.linkDetail.shareTwitter')}
        </Button>
        <Button
          component="a"
          variant="outline"
          href={facebookUrl(link.shortUrl)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('web.linkDetail.shareFacebook')}
        </Button>
      </Group>
    </Paper>
  );
}
