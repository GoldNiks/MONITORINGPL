import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";

class StartupErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("AI Shop Hub render error:", error, info?.componentStack || "");
  }

  render() {
    if (this.state.error) {
      return (
        <main className="startup-error" style={{
          minHeight: "100vh", boxSizing: "border-box", padding: "48px",
          background: "#09090b", color: "#f4f4f5", fontFamily: "Segoe UI, Arial, sans-serif"
        }}>
          <div style={{ color: "#f87171", fontSize: "12px", fontWeight: 700, letterSpacing: ".12em" }}>
            AI SHOP HUB · RENDER ERROR
          </div>
          <h1>Не удалось отобразить интерфейс</h1>
          <p style={{ color: "#a1a1aa" }}>Текст ошибки:</p>
          <pre style={{
            whiteSpace: "pre-wrap", overflowWrap: "anywhere", padding: "18px",
            background: "#18181b", border: "1px solid #3f3f46", borderRadius: "10px"
          }}>{String(this.state.error?.stack || this.state.error)}</pre>
          <p style={{ color: "#a1a1aa" }}>Сообщи разработчику этот текст ошибки.</p>
        </main>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <StartupErrorBoundary>
      <App />
    </StartupErrorBoundary>
  </React.StrictMode>
);
