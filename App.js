import React, { useEffect, useMemo, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Alert, FlatList, Image, Linking, SafeAreaView, StatusBar, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import * as Network from "expo-network";
import { Audio, Video } from "expo-av";

const GREEN = "#142B68", PANEL = "#203A83", GOLD = "#A98BFF", MUTED = "#C8D4F5";
const ROOT = FileSystem.documentDirectory + "offline-bank/";
const QUEUE_KEY = "wifi-bank-download-queue-v1";
const tabs = ["HOME", "MY BANK", "DOWNLOADS", "SETTINGS"];

export default function App() {
  const [tab, setTab] = useState("HOME");
  const [items, setItems] = useState([]);
  const [network, setNetwork] = useState("Checking connection…");
  const [wifi, setWifi] = useState(false);
  const [playing, setPlaying] = useState(null);
  const [sound, setSound] = useState(null);
  const [dark, setDark] = useState(true);
  const [downloadUrl, setDownloadUrl] = useState("");
  const [podcastFeedUrl, setPodcastFeedUrl] = useState("");
  const [downloadQueue, setDownloadQueue] = useState([]);
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const processingDownload = useRef(false);

  const refresh = async () => {
    try {
      await FileSystem.makeDirectoryAsync(ROOT, { intermediates: true });
      const names = await FileSystem.readDirectoryAsync(ROOT);
      const files = await Promise.all(names.map(async name => {
        const uri = ROOT + name;
        const info = await FileSystem.getInfoAsync(uri);
        return { name, uri, size: info.size || 0 };
      }));
      setItems(files);
    } catch (e) { console.warn("Storage scan:", e); }
  };

  useEffect(() => {
    refresh();
    const check = async () => {
      try {
        const state = await Network.getNetworkStateAsync();
        setWifi(!!state.isConnected && state.type === Network.NetworkStateType.WIFI);
        setNetwork(!state.isConnected ? "Offline" : state.type === Network.NetworkStateType.WIFI ? "Connected to WiFi" : "Mobile connection");
      } catch { setNetwork("Connection status unavailable"); }
    };
    check();
    const timer = setInterval(check, 5000);
    return () => { clearInterval(timer); if (sound) sound.unloadAsync(); };
  }, []);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(QUEUE_KEY).then(raw => {
      if (!active || !raw) return;
      const saved = JSON.parse(raw);
      if (Array.isArray(saved)) setDownloadQueue(saved.filter(x => typeof x === "string" && (x.startsWith("http://") || x.startsWith("https://"))));
    }).catch(e => console.warn("Queue restore:", e)).finally(() => { if (active) setQueueLoaded(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!queueLoaded) return;
    AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(downloadQueue)).catch(e => console.warn("Queue save:", e));
  }, [downloadQueue, queueLoaded]);

  useEffect(() => {
    if (!queueLoaded || !wifi || downloadQueue.length === 0 || processingDownload.current) return;
    processingDownload.current = true;
    const runNext = async () => {
      const url = downloadQueue[0];
      setDownloading(true);
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("Only HTTP and HTTPS links are supported.");
        let filename = decodeURIComponent(parsed.pathname.split("/").pop() || "wifi-bank-download");
        filename = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
        if (!filename || filename === "_" || !filename.includes(".")) filename = "download_" + Date.now();
        await FileSystem.makeDirectoryAsync(ROOT, { intermediates: true });
        const destination = ROOT + Date.now() + "_" + filename;
        const result = await FileSystem.downloadAsync(url, destination);
        if (result.status < 200 || result.status >= 300) throw new Error("The server returned HTTP " + result.status);
        setDownloadQueue(q => q.slice(1));
        await refresh();
        Alert.alert("Download saved", filename + " is now in My BANK for offline access.");
      } catch (e) {
        setDownloadQueue(q => q.slice(1));
        Alert.alert("Download failed", String(e.message || e));
      } finally {
        processingDownload.current = false;
        setDownloading(false);
      }
    };
    runNext();
  }, [wifi, downloadQueue, queueLoaded]);

  const addDownload = () => {
    const value = downloadUrl.trim();
    if (!value.startsWith("https://") && !value.startsWith("http://")) {
      Alert.alert("Enter a valid link", "Use a direct HTTP or HTTPS file link. Only save content you own or have permission to download.");
      return;
    }
    setDownloadQueue(q => [...q, value]);
    setDownloadUrl("");
  };

  const addPodcastFeed = async () => {
    const feedUrl = podcastFeedUrl.trim();
    if (!/^https?:\\/\\//i.test(feedUrl)) {
      Alert.alert("Enter a podcast feed URL", "Paste an RSS or Atom podcast feed link.");
      return;
    }
    try {
      const response = await fetch(feedUrl);
      if (!response.ok) throw new Error("Feed returned HTTP " + response.status);
      const xml = await response.text();
      const blocks = [...xml.matchAll(/<(item|entry)\\b[\\s\\S]*?<\\/\\1>/gi)].map(m => m[0]);
      const links = [];
      for (const block of blocks) {
        const enclosure = block.match(/<enclosure\\b[^>]*\\burl=["']([^"']+)["']/i)
          || block.match(/<link\\b[^>]*\\brel=["']enclosure["'][^>]*\\bhref=["']([^"']+)["']/i)
          || block.match(/<media:content\\b[^>]*\\burl=["']([^"']+)["']/i);
        if (enclosure && /^https?:\\/\\//i.test(enclosure[1])) links.push(enclosure[1].replace(/&amp;/g, "&"));
      }
      const unique = [...new Set(links)].slice(0, 10);
      if (!unique.length) throw new Error("No downloadable episode enclosures were found in this feed.");
      setDownloadQueue(q => [...q, ...unique]);
      setPodcastFeedUrl("");
      Alert.alert("Podcast episodes added", unique.length + " recent episode link(s) added. They will download when WiFi is connected.");
    } catch (e) {
      Alert.alert("Could not read podcast feed", String(e.message || e));
    }
  };

  const totalBytes = useMemo(() => items.reduce((sum, item) => sum + item.size, 0), [items]);
  const gb = (totalBytes / (1024 ** 3)).toFixed(2);
  const formatSize = bytes => bytes > 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(2) + " GB" : bytes > 1024 ** 2 ? (bytes / 1024 ** 2).toFixed(1) + " MB" : (bytes / 1024).toFixed(0) + " KB";

  const bankFile = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true, type: "*/*" });
      if (result.canceled) return;
      await FileSystem.makeDirectoryAsync(ROOT, { intermediates: true });
      for (const file of result.assets) {
        const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
        const destination = ROOT + Date.now() + "_" + safe;
        await FileSystem.copyAsync({ from: file.uri, to: destination });
      }
      await refresh();
      Alert.alert("Added to My BANK", "Your selected files are now stored inside WiFi BANK and available offline.");
    } catch (e) { Alert.alert("Import failed", String(e.message || e)); }
  };

  const play = async item => {
    try {
      if (sound) { await sound.unloadAsync(); setSound(null); }
      const ext = item.name.split(".").pop().toLowerCase();
      if (["mp3","m4a","aac","wav","ogg","flac"].includes(ext)) {
        const { sound: player } = await Audio.Sound.createAsync({ uri: item.uri }, { shouldPlay: true });
        setSound(player); setPlaying(item.name);
      } else if (["mp4","mov","m4v","webm"].includes(ext)) setPlaying(item.name);
      else Alert.alert("Saved file", "This file is safely stored offline. Open it with a compatible app on your device.");
    } catch (e) { Alert.alert("Playback error", String(e.message || e)); }
  };

  const remove = item => Alert.alert("Remove from My BANK?", item.name, [{ text:"Cancel", style:"cancel" }, { text:"Remove", style:"destructive", onPress: async () => { await FileSystem.deleteAsync(item.uri, { idempotent:true }); refresh(); } }]);
  const bg = dark ? GREEN : "#F3F6F2", card = dark ? PANEL : "#FFFFFF", fg = dark ? "#FFFFFF" : "#17251C", muted = dark ? MUTED : "#607468";

  return <SafeAreaView style={[styles.safe, { backgroundColor:bg }]}>
    <StatusBar barStyle={dark ? "light-content" : "dark-content"} backgroundColor={bg} />
    <View style={styles.header}>
      <Image source={require("./assets/logo.png")} style={styles.brandLogo} resizeMode="contain" />
      <View style={{flex:1}}><Text style={[styles.brand,{color:"#FFFFFF"}]}>WiFi BANK</Text><Text style={[styles.tag,{color:muted}]}>DOWNLOAD ON WIFI. ENJOY OFFLINE.</Text></View>
      <View style={[styles.status,{backgroundColor:wifi?"#3157B7":"#4B3A83"}]}><Text style={styles.statusText}>{wifi?"WiFi":"OFFLINE / DATA"}</Text></View>
    </View>
    <FlatList
      contentContainerStyle={styles.content}
      data={tab === "MY BANK" ? items : []}
      keyExtractor={item=>item.uri}
      ListHeaderComponent={
        <View>
          {tab === "HOME" && <>
            <View style={[styles.hero,{backgroundColor:card}]}>
              <Text style={[styles.eyebrow,{color:muted}]}>YOUR OFFLINE BANK</Text>
              <Text style={[styles.big,{color:fg}]}>{gb} GB</Text>
              <Text style={{color:muted}}>Stored safely on this device</Text>
              <View style={styles.stats}><View><Text style={[styles.statValue,{color:GOLD}]}>{items.length}</Text><Text style={{color:muted}}>Files banked</Text></View><View><Text style={[styles.statValue,{color:GOLD}]}>{formatSize(totalBytes)}</Text><Text style={{color:muted}}>Storage used</Text></View></View>
            </View>
            <View style={[styles.connection,{backgroundColor:card}]}><Text style={{color:fg,fontWeight:"700"}}>Connection</Text><Text style={{color:muted,marginTop:4}}>{network}</Text><Text style={{color:muted,fontSize:12,marginTop:8}}>Downloads should use WiFi. Offline playback works without a connection.</Text></View>
            <Text style={[styles.section,{color:fg}]}>YOUR CONTENT</Text>
            <View style={styles.grid}>
              {["Videos","Music","Podcasts","Documents","Photos","More files"].map((x,i)=><TouchableOpacity key={x} onPress={()=>setTab("MY BANK")} style={[styles.tile,{backgroundColor:card}]}><Text style={{fontSize:23}}>{["▶","♫","🎙","▤","▧","＋"][i]}</Text><Text style={{color:fg,fontWeight:"700",marginTop:8}}>{x}</Text><Text style={{color:muted,fontSize:11}}>Browse offline</Text></TouchableOpacity>)}
            </View>
          </>}
          {tab === "MY BANK" && <><Text style={[styles.section,{color:fg}]}>MY BANK · {items.length} FILES</Text>{items.length===0 && <Text style={{color:muted,marginTop:16}}>Your Offline BANK is empty. Import files to get started.</Text>}</>}
          {tab === "DOWNLOADS" && <><Text style={[styles.section,{color:fg}]}>DOWNLOADS</Text><View style={[styles.connection,{backgroundColor:card}]}><Text style={{color:fg,fontWeight:"700"}}>WiFi-only download queue</Text><Text style={{color:muted,marginTop:6}}>Add a direct file link. WiFi BANK waits for WiFi before downloading. Only save content you own or are authorized to download.</Text><TextInput value={downloadUrl} onChangeText={setDownloadUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://example.com/file.mp4" placeholderTextColor={muted} style={{marginTop:14,padding:13,borderRadius:10,backgroundColor:dark?"#142B68":"#EDF2ED",color:fg}}/><TouchableOpacity onPress={addDownload} style={[styles.primary,{marginTop:12,marginBottom:8}]}><Text style={styles.primaryText}>＋ ADD TO WIFI QUEUE</Text></TouchableOpacity><Text style={{color:muted,fontSize:12}}>{downloadQueue.length} waiting · {downloading ? "Downloading now…" : wifi ? "WiFi connected" : "Waiting for WiFi"} · Queue saved on this device</Text></View><Text style={{color:muted,fontSize:12}}>Supported: direct HTTP(S) file links and public podcast RSS/Atom feeds that expose downloadable enclosures. YouTube, Spotify and social-media pages are not direct file links; use each service’s official offline/download or creator-export feature. WiFi BANK does not bypass DRM, subscriptions or platform restrictions.</Text><View style={{height:1,backgroundColor:muted,opacity:0.25,marginVertical:14}}/><Text style={{color:fg,fontWeight:"700"}}>Add a podcast RSS feed</Text><Text style={{color:muted,fontSize:12,marginTop:5}}>Paste a public podcast feed. WiFi BANK will find up to 10 recent downloadable episode links and add them to your WiFi queue.</Text><TextInput value={podcastFeedUrl} onChangeText={setPodcastFeedUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://podcast.example.com/feed.xml" placeholderTextColor={muted} style={{marginTop:10,padding:13,borderRadius:10,backgroundColor:dark?"#142B68":"#EDF2ED",color:fg}}/><TouchableOpacity onPress={addPodcastFeed} style={[styles.primary,{marginTop:10,marginBottom:8}]}><Text style={styles.primaryText}>＋ ADD PODCAST EPISODES</Text></TouchableOpacity></>}
          {tab === "SETTINGS" && <><Text style={[styles.section,{color:fg}]}>SETTINGS</Text><TouchableOpacity style={[styles.setting,{backgroundColor:card}]} onPress={()=>setDark(!dark)}><Text style={{color:fg}}>Dark mode</Text><Text style={{color:GOLD}}>{dark?"ON":"OFF"}</Text></TouchableOpacity><View style={[styles.connection,{backgroundColor:card}]}><Text style={{color:fg,fontWeight:"800",fontSize:16}}>About WiFi BANK</Text><Text style={{color:muted,marginTop:6}}>Your personal offline media library. Files stay on your device.</Text><View style={{height:1,backgroundColor:muted,opacity:0.25,marginVertical:14}}/><Text style={{color:GOLD,fontWeight:"900",letterSpacing:1}}>CREATED BY DOCTOR ZUZA</Text><Text style={{color:fg,marginTop:10,fontWeight:"700"}}>Facebook</Text><Text style={{color:muted,marginTop:3}}>DOCTOR ZUZA</Text><Text style={{color:fg,marginTop:10,fontWeight:"700"}}>WhatsApp</Text><TouchableOpacity onPress={()=>Linking.openURL("https://wa.me/27786687202")}><Text style={{color:GOLD,marginTop:3,textDecorationLine:"underline"}}>078 668 7202 · Message the creator</Text></TouchableOpacity></View></>}
        </View>
      }
      renderItem={({item})=><TouchableOpacity onPress={()=>play(item)} onLongPress={()=>remove(item)} style={[styles.file,{backgroundColor:card}]}><Text style={{fontSize:22}}>▣</Text><View style={{flex:1,marginLeft:12}}><Text numberOfLines={1} style={{color:fg,fontWeight:"700"}}>{item.name}</Text><Text style={{color:muted,fontSize:12}}>{formatSize(item.size)} · Tap to open · Hold to remove</Text></View><Text style={{color:GOLD}}>▶</Text></TouchableOpacity>}
      ListFooterComponent={tab==="HOME" || tab==="MY BANK" ? <TouchableOpacity onPress={bankFile} style={styles.primary}><Text style={styles.primaryText}>＋  BANK FILES FROM THIS DEVICE</Text></TouchableOpacity> : null}
    />
    {playing && items.find(x=>x.name===playing) && ["mp4","mov","m4v","webm"].includes(playing.split(".").pop().toLowerCase()) && <View style={{padding:12,backgroundColor:"#000"}}><Video source={{uri:items.find(x=>x.name===playing).uri}} useNativeControls resizeMode="contain" style={{width:"100%",height:210}} onPlaybackStatusUpdate={s=>{if(s.didJustFinish)setPlaying(null);}}/><TouchableOpacity onPress={()=>setPlaying(null)}><Text style={{color:"white",textAlign:"right",padding:8}}>Close player ✕</Text></TouchableOpacity></View>}
    <View style={[styles.nav,{backgroundColor:card}]}>{tabs.map(t=><TouchableOpacity key={t} onPress={()=>setTab(t)} style={styles.navItem}><Text style={{color:tab===t?GOLD:muted,fontSize:10,fontWeight:"800"}}>{t}</Text></TouchableOpacity>)}</View>
  </SafeAreaView>;
}
const styles=StyleSheet.create({safe:{flex:1},header:{flexDirection:"row",alignItems:"center",paddingHorizontal:18,paddingVertical:14,gap:10},brandLogo:{width:58,height:58,borderRadius:12,backgroundColor:"#142044"},brand:{fontSize:21,fontWeight:"900",letterSpacing:1},tag:{fontSize:8,letterSpacing:1.1,marginTop:2},status:{paddingHorizontal:9,paddingVertical:6,borderRadius:20},statusText:{color:"#fff",fontSize:9,fontWeight:"800"},content:{padding:16,paddingBottom:26},hero:{padding:20,borderRadius:20,marginBottom:12},eyebrow:{fontSize:11,letterSpacing:1.4,fontWeight:"800"},big:{fontSize:38,fontWeight:"900",marginTop:8},stats:{flexDirection:"row",gap:45,marginTop:20},statValue:{fontSize:19,fontWeight:"800"},connection:{padding:16,borderRadius:16,marginBottom:20},section:{fontSize:13,fontWeight:"900",letterSpacing:1.2,marginBottom:12,marginTop:8},grid:{flexDirection:"row",flexWrap:"wrap",gap:10},tile:{width:"48%",padding:16,borderRadius:15,minHeight:112},primary:{backgroundColor:GOLD,padding:17,borderRadius:15,alignItems:"center",marginTop:18,marginBottom:15},primaryText:{color:GREEN,fontWeight:"900",fontSize:12,letterSpacing:.5},file:{padding:14,borderRadius:14,flexDirection:"row",alignItems:"center",marginBottom:9},nav:{flexDirection:"row",paddingVertical:14,paddingHorizontal:5,borderTopWidth:1,borderTopColor:"#456052"},navItem:{flex:1,alignItems:"center"},setting:{padding:17,borderRadius:14,marginBottom:12,flexDirection:"row",justifyContent:"space-between"}});
