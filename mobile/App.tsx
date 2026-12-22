import { StatusBar } from 'expo-status-bar';
import React, { useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { EntryScreen } from './src/screens/EntryScreen';
import { ZoneChatScreen } from './src/screens/ZoneChatScreen';
import type { Coords, LocationSource } from './src/types';

interface ActiveSession {
  username: string;
  initialCoords: Coords;
  initialSource: LocationSource;
}

export default function App() {
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [lastUsername, setLastUsername] = useState<string | undefined>(undefined);

  const handleEnter = (
    username: string,
    initialCoords: Coords,
    initialSource: LocationSource
  ) => {
    setLastUsername(username);
    setSession({ username, initialCoords, initialSource });
  };

  const handleLeave = () => {
    setSession(null);
  };

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {session ? (
        <ZoneChatScreen
          username={session.username}
          initialCoords={session.initialCoords}
          initialSource={session.initialSource}
          onLeave={handleLeave}
        />
      ) : (
        <EntryScreen initialUsername={lastUsername} onEnter={handleEnter} />
      )}
    </SafeAreaProvider>
  );
}
