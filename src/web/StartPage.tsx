import { Container, Text, Title } from '@mantine/core';

export function StartPage() {
  return (
    <Container py="xl">
      <Title order={1}>Shortforge</Title>
      <Text c="dimmed">Self-hostable URL shortener</Text>
    </Container>
  );
}
