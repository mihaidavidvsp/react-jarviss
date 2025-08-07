import React, { useState, useEffect, useRef, useCallback } from 'react';
import { usePorcupine } from "@picovoice/porcupine-react";
import './App.css';

const SCROLL_THRESHOLD = 400;
const SPEECH_RECOGNITION_TIMEOUT = 3000;

const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

function App() {
  // --- STATE AND REFS DECLARATIONS ---
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isAutoScrollingActive, setIsAutoScrollingActive] = useState(true);
  const [showScrollToBottomButton, setShowScrollToBottomButton] = useState(false);
  const [isListeningForSpeech, setIsListeningForSpeech] = useState(false);
  const [activeListener, setActiveListener] = useState('none');

  const recognitionRef = useRef(null);
  const listeningTimeoutRef = useRef(null);
  const inputRef = useRef('');
  const messagesRef = useRef([]);
  const chatDisplayRef = useRef(null);
  const messagesEndRef = useRef(null);

  const porcupineKeyword = {
    publicPath: "/hey_jarvis_wasm.ppn",
    label: "heyJarvisKeywordModel",
  };
  const porcupineModel = { publicPath: "/porcupine_params.pv" };
  const ACCESS_KEY = "key";
  
  // --- PORCUPINE HOOKS ---
  const {
    keywordDetection,
    isLoaded,
    error,
    init,
    start,
    stop,
    release,
  } = usePorcupine();

  // --- MEMOIZED CALLBACKS (DEFINED BEFORE USEEFFECT) ---
  const stopSpeechRecognition = useCallback(() => {
    if (recognitionRef.current) {
      console.log("Web Speech API: Attempting to stop...");
      recognitionRef.current.stop();
    }
  }, []);

  const handleSendMessage = useCallback(async (messageContent) => {
    const contentToSend = typeof messageContent === 'string' ? messageContent.trim() : input.trim();
    if (contentToSend === '') return;
    
    // Explicitly stop all listening before sending the message
    stopSpeechRecognition();
    if (activeListener === 'porcupine') {
      await stop();
      setActiveListener('none');
      console.log("Porcupine: Stopped for message sending.");
    }
    
    const userMessage = { role: 'user', content: contentToSend };
    setMessages((prevMessages) => [...prevMessages, userMessage]);
    setInput('');
    setIsLoading(true);

    let assistantMessageIndex = -1;
    setMessages(prevMessages => {
      const newMessages = [...prevMessages, { role: 'assistant', content: 'Thinking...', thinking: true }];
      assistantMessageIndex = newMessages.length - 1;
      return newMessages;
    });

    try {
      const response = await fetch('/api/chat-with-ollama', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prompt: userMessage.content }),
      });
      if (!response.body) {
        throw new Error('Response body is null or undefined.');
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let accumulatedContent = '';
      let isError = false;
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n');
        for (const line of lines) {
          if (line.trim() === '') continue;
          try {
            const parsedChunk = JSON.parse(line);
            if (parsedChunk.success) {
              const newContent = parsedChunk.ollamaResponseChunk || '';
              accumulatedContent += newContent;
              setMessages(prevMessages => {
                const updatedMessages = [...prevMessages];
                if (assistantMessageIndex !== -1 && updatedMessages[assistantMessageIndex]) {
                  updatedMessages[assistantMessageIndex] = {
                    ...updatedMessages[assistantMessageIndex],
                    content: accumulatedContent,
                    thinking: false,
                  };
                }
                return updatedMessages;
              });
            } else {
              if (!isError) {
                setMessages(prevMessages => {
                  const updatedMessages = [...prevMessages];
                  const errorMessage = {
                      role: 'error',
                      content: `Server Error: ${parsedChunk.error || 'Unknown error'}. Details: ${parsedChunk.details || 'N/A'}`,
                  };
                  if (assistantMessageIndex !== -1) {
                      updatedMessages.splice(assistantMessageIndex, 1, errorMessage);
                  } else {
                      updatedMessages.push(errorMessage);
                  }
                  return updatedMessages;
                });
                isError = true;
              }
            }
          } catch (jsonError) {
            console.warn('Could not parse JSON chunk:', line, jsonError);
            if (!isError) {
              setMessages(prevMessages => {
                  const updatedMessages = [...prevMessages];
                  const errorMessage = {
                      role: 'error',
                      content: `Parsing Error: Could not read server response. (${jsonError.message})`,
                  };
                  if (assistantMessageIndex !== -1) {
                      updatedMessages.splice(assistantMessageIndex, 1, errorMessage);
                  } else {
                      updatedMessages.push(errorMessage);
                  }
                  return updatedMessages;
              });
              isError = true;
            }
          }
        }
      }
      if (!accumulatedContent && !isError) {
        setMessages(prevMessages => {
          const updatedMessages = [...prevMessages];
          if (assistantMessageIndex !== -1 && updatedMessages[assistantMessageIndex]) {
            updatedMessages[assistantMessageIndex] = {
              ...updatedMessages[assistantMessageIndex],
              thinking: false,
              content: 'No response content received.',
            };
          }
          return updatedMessages;
        });
      }
    } catch (error) {
      console.error('Error sending message or processing stream:', error);
      setMessages(prevMessages => {
        const updatedMessages = [...prevMessages];
        const errorMessage = {
            role: 'error',
            content: `Network error: Could not connect to the server or stream failed. Please ensure both Express and Ollama servers are running. (${error.message})`,
        };
        if (assistantMessageIndex !== -1) {
            updatedMessages.splice(assistantMessageIndex, 1, errorMessage);
        } else {
            updatedMessages.push(errorMessage);
        }
        return updatedMessages;
      });
    } finally {
      setIsLoading(false);
      // Add a small delay before restarting Porcupine to ensure cleanup is complete
      setTimeout(async () => {
        if (activeListener === 'none' && !isLoading) {  // Only restart if not already active
          try {
            await start();
            setActiveListener('porcupine');
            console.log("Porcupine: Resumed listening for wake word.");
          } catch (e) {
            console.error("Porcupine: Failed to restart after message completion:", e);
          }
        }
      }, 500);
    }
  }, [input, setMessages, setInput, setIsLoading, activeListener, stop, start, stopSpeechRecognition]);


  const startSpeechRecognition = useCallback(() => {
    if (recognitionRef.current && !isLoading) {
      console.log("Web Speech API: Attempting to start...");
      try {
        recognitionRef.current.start();
        setActiveListener('speech');
      } catch (e) {
        console.error("Web Speech API: Error starting recognition:", e);
        // If it fails to start, hand control back to Porcupine
        start();
        setActiveListener('porcupine');
      }
    }
  }, [isLoading, start]);
  
  const toggleSpeechRecognition = async () => {
    if (isLoading) {
      console.log("Cannot toggle speech recognition while a response is loading.");
      return;
    }

    if (isListeningForSpeech) {
      // User clicked to stop Web Speech API - restart Porcupine
      stopSpeechRecognition();
      setActiveListener('none');
      // Add small delay to ensure Web Speech API fully stops
      setTimeout(async () => {
        if (activeListener === 'none' && !isLoading) {
          try {
            await start();
            setActiveListener('porcupine');
            console.log("Porcupine: Resumed listening after manual speech stop.");
          } catch (e) {
            console.error("Porcupine: Failed to restart after manual speech stop:", e);
          }
        }
      }, 300);
    } else {
      // User clicked to start Web Speech API manually
      if (activeListener === 'porcupine') {
        await stop();
        setActiveListener('none');
      }
      startSpeechRecognition();
    }
  };

  // --- USEEFFECT HOOKS ---

  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    if (isAutoScrollingActive) {
      setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
      }, 0);
    }
  }, [messages, isAutoScrollingActive]);

  useEffect(() => {
    const element = chatDisplayRef.current;
    if (element) {
      const handleScroll = () => {
        const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
        const SCROLL_TOLERANCE_FOR_BOTTOM = 10;
        setIsAutoScrollingActive(distanceFromBottom <= SCROLL_TOLERANCE_FOR_BOTTOM);
        setShowScrollToBottomButton(distanceFromBottom > SCROLL_THRESHOLD);
      };

      element.addEventListener('scroll', handleScroll);
      handleScroll();
      return () => {
        element.removeEventListener('scroll', handleScroll);
      };
    }
  }, []);

  // Initialize Web Speech API
  useEffect(() => {
    if (SpeechRecognition && !recognitionRef.current) {
        recognitionRef.current = new SpeechRecognition();
    }

    if (!recognitionRef.current) {
      console.error("Web Speech API is not supported in this browser.");
      return;
    }

    const recognition = recognitionRef.current;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = 'en-US';

    const handleStart = () => {
      console.log('Web Speech API: Started listening...');
      setIsListeningForSpeech(true);
      setActiveListener('speech');
      setInput('');
    };

    const handleResult = (event) => {
      clearTimeout(listeningTimeoutRef.current);
      
      let finalTranscript = '';
      let interimTranscript = '';
      let isFinal = false;
      
      // Process all results
      Array.from(event.results).forEach(result => {
        const transcript = result[0].transcript;
        if (result.isFinal) {
          finalTranscript += transcript;
          isFinal = true;
        } else {
          interimTranscript += transcript;
        }
      });

      // Show interim results in the input field
      setInput(interimTranscript || finalTranscript);

      if (isFinal) {
        console.log('Web Speech API: Final result received:', finalTranscript);
        
        const messageToSend = finalTranscript.trim();
        
        console.log('Web Speech API: Message to send:', messageToSend);
        
        if (messageToSend && messageToSend.length > 0) {
          // Clear input and send the message
          setInput('');
          handleSendMessage(messageToSend);
        } else {
          console.log('Web Speech API: No valid message after cleaning. Stopping.');
          setInput('');
          stopSpeechRecognition();
          // Restart Porcupine after a brief delay
          setTimeout(async () => {
            if (activeListener === 'none') {  // Only restart if not already active
              try {
                await start();
                setActiveListener('porcupine');
                console.log("Porcupine: Resumed listening for wake word after empty speech.");
              } catch (e) {
                console.error("Porcupine: Failed to restart after empty speech:", e);
              }
            }
          }, 500);
        }
      } else {
        // Set timeout for interim results
        listeningTimeoutRef.current = setTimeout(() => {
          console.log('Web Speech API: Timeout reached. Stopping.');
          stopSpeechRecognition();
          // Restart Porcupine after timeout
          setTimeout(async () => {
            if (activeListener === 'none') {  // Only restart if not already active
              try {
                await start();
                setActiveListener('porcupine');
                console.log("Porcupine: Resumed listening for wake word after timeout.");
              } catch (e) {
                console.error("Porcupine: Failed to restart after timeout:", e);
              }
            }
          }, 500);
        }, SPEECH_RECOGNITION_TIMEOUT);
      }
    };

    const handleEnd = () => {
      console.log('Web Speech API: Ended.');
      setIsListeningForSpeech(false);
      setActiveListener('none');
      clearTimeout(listeningTimeoutRef.current);
      setTimeout(async () => {
        // You can reuse the core logic from your other useEffect here.
        // Check !isLoading to avoid restarting while a message is processing.
        if (isLoaded && !isLoading) { 
          try {
            await start();
            setActiveListener('none');
            console.log("Porcupine: Resumed listening because Web Speech ended.");
          } catch (e) {
            console.error("Porcupine: Failed to restart from onEnd:", e);
          }
        }
      }, 300); // A 300ms delay is safe.
    };


    const handleError = (event) => {
      console.error('Web Speech API: Error:', event.error);
      setIsListeningForSpeech(false);
      setActiveListener('none');
      clearTimeout(listeningTimeoutRef.current);
      
      // Only restart Porcupine if not already active and not loading
      setTimeout(async () => {
        if (activeListener === 'none' && !isLoading) {
          try {
            await start();
            setActiveListener('porcupine');
            console.log("Porcupine: Resumed listening for wake word after speech error.");
          } catch (e) {
            console.error("Porcupine: Failed to restart after speech error:", e);
          }
        }
      }, 500);
    };

    recognition.onstart = handleStart;
    recognition.onresult = handleResult;
    recognition.onend = handleEnd;
    recognition.onerror = handleError;
    
    return () => {
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onend = null;
      recognition.onerror = null;
    };
  }, [handleSendMessage, stopSpeechRecognition, start]);

  // PORCUPINE ENGINE INITIALIZATION AND LIFECYCLE MANAGEMENT
  useEffect(() => {
    let isInitializing = false;
    
    const initializePorcupine = async () => {
      if (isInitializing) return;
      isInitializing = true;
      
      console.log("Porcupine: Initializing...");
      try {
        await init(ACCESS_KEY, porcupineKeyword, porcupineModel);
        console.log("Porcupine: Initialization successful.");
        if (!isLoading) {
          await start();
          setActiveListener('porcupine');
          console.log("Porcupine: Listening for wake word...");
        }
      } catch (e) {
        console.error("Porcupine: Failed to initialize.", e);
      } finally {
        isInitializing = false;
      }
    };
    
    if (!isLoaded && activeListener === 'none') {
      initializePorcupine();
    }
    
    // Only release on unmount, not on every re-render
    return () => {
      if (isLoaded) {
        console.log("Porcupine: Releasing resources on unmount...");
        release();
      }
    };
  }, [isLoaded]); // Removed problematic dependencies
  // Add a separate useEffect to handle initial Porcupine startup
  useEffect(() => {
    const startPorcupineIfReady = async () => {
      if (isLoaded && activeListener === 'none' && !isLoading) {
        try {
          await start();
          setActiveListener('porcupine');
          console.log("Porcupine: Started listening for wake word.");
        } catch (e) {
          console.error("Porcupine: Failed to start listening:", e);
        }
      }
    };

    startPorcupineIfReady();
  }, [isLoaded, isLoading]);
  useEffect(() => {
    if (keywordDetection !== null && activeListener === 'porcupine' && !isLoading) {
      console.log(`Porcupine: Wake word detected: ${keywordDetection.label}.`);
      console.log("Porcupine: Stopping and handing off to Web Speech API.");
      
      const handoff = async () => {
        await stop();
        setActiveListener('none');
        // Add a small delay before starting speech recognition to ensure Porcupine is fully stopped
        setTimeout(() => {
          startSpeechRecognition();
        }, 200);
      };
      handoff();
    }
  }, [keywordDetection, isLoading, stop, startSpeechRecognition]);

  const handleInputChange = (e) => {
    setInput(e.target.value);
  };

  const handleKeyPress = (e) => {
    if (e.key === 'Enter') {
      if (e.shiftKey) {
        e.preventDefault();
        setInput(prevInput => prevInput + '\n');
      } else if (!isLoading) {
        e.preventDefault();
        handleSendMessage();
      }
    }
  };

  const jarvisAvatarUrl = "/images/J.A.R.V.I.S..webp";

  return (
    <div className="chat-app-container">
      <header className="chat-header">
        <h1 className="chat-header-title">Jarvis🤖</h1>
      </header>

      <div ref={chatDisplayRef} className="chat-messages-display custom-scrollbar">
        {messages.length === 0 && (
          <div className="chat-welcome-message">
            <p>👋 Hello! Type a message to start chatting with Ollama (Llama 3.1)!</p>
            <p className="chat-welcome-message-hint">Or say "Hey Jarvis..." to send a message hands-free!</p>
            {error && <p className="error-message">Porcupine Error: {error.message}</p>}
            {activeListener === 'none' && !isLoaded && <p>Loading Porcupine engine...</p>}
            {activeListener === 'none' && isLoaded && !isLoading && <p className="warning-message">Waiting for Porcupine to start. Check browser microphone permissions.</p>}
          </div>
        )}

        {messages.map((msg, index) => (
          <div
            key={index}
            className={`message-row ${msg.role === 'user' ? 'message-row-user' : 'message-row-assistant'}`}
          >
            {msg.role === 'assistant' && (
              <div className="assistant-info-container">
                <img
                  src={jarvisAvatarUrl}
                  alt="Jarvis Avatar"
                  className="assistant-avatar"
                  onError={(e) => { e.target.onerror = null; e.target.src = "https://placehold.co/36x36/cccccc/ffffff?text=J"; }}
                />
                <span className="assistant-name">Jarvis</span>
                {msg.thinking && (
                  <div className="loading-spinner-inline">
                    <svg viewBox="0 0 24 24">
                      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" className="spinner-path-opacity"></circle>
                      <path fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" className="spinner-path-fill"></path>
                    </svg>
                  </div>
                )}
              </div>
            )}

            <div
              className={`message-bubble ${
                msg.role === 'user'
                  ? 'message-bubble-user'
                  : msg.role === 'assistant'
                  ? 'message-bubble-assistant'
                  : 'message-bubble-error'
              }`}
            >
              <p className="message-content">
                {msg.content}
              </p>
            </div>
          </div>
        ))}
        <div ref={messagesEndRef} className="chat-scroll-anchor" />
      </div>

      {showScrollToBottomButton && (
        <button className="scroll-to-bottom-button" onClick={() => messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })}>
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 14l-7 7m0 0l-7-7m7 7V3" />
          </svg>
        </button>
      )}

      <div className="chat-input-area">
        {recognitionRef.current && (
          <button
            onClick={toggleSpeechRecognition}
            className={`chat-microphone-button ${isListeningForSpeech ? 'listening' : ''}`}
            aria-label={isListeningForSpeech ? 'Stop listening' : 'Start voice input'}
            disabled={isLoading}
          >
            {isListeningForSpeech ? (
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="listening-icon">
                <path d="M12 2a10 10 0 1010 10A10 10 0 0012 2zM12 16a4 4 0 10-4-4 4 4 0 004 4z"></path>
              </svg>
            ) : (
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z"></path>
                <path d="M19 10v2a7 7 0 01-14 0v-2"></path>
                <line x1="12" y1="19" x2="12" y2="23"></line>
                <line x1="8" y1="23" x2="16" y2="23"></line>
              </svg>
            )}
          </button>
        )}

        <textarea
          className="chat-input-field"
          placeholder="Type your message here..."
          value={input}
          onChange={handleInputChange}
          onKeyPress={handleKeyPress}
          disabled={isLoading || isListeningForSpeech}
          rows={1}
        />
        <button
          onClick={() => handleSendMessage()}
          className="chat-send-button"
          disabled={isLoading || input.trim() === ''}
        >
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M14 5l7 7m0 0l-7 7m7-7H3" />
          </svg>
        </button>
      </div>
    </div>
  );
}

export default App;