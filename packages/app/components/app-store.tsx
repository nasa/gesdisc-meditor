import { createContext, useState } from 'react'

export interface Notification {
    message: String
    type?: 'ok' | 'warning' | 'error'
}

const DEFAULTS = {
    notification: null,
    setNotification: (_notification: Notification) => {},
    setSuccessNotification: (_message: String) => {},
    setWarningNotification: (_message: String) => {},
    setErrorNotification: (_message: String) => {},
}

export const AppContext = createContext(DEFAULTS)

const AppStore = props => {
    const [notification, setNotification] = useState<Notification>(null)

    function setSuccessNotification(message) {
        setNotification({ message, type: 'ok' })
    }

    function setWarningNotification(message) {
        setNotification({ message, type: 'warning' })
    }

    function setErrorNotification(message) {
        setNotification({ message, type: 'error' })
    }

    const store = {
        notification,
        setNotification,
        setSuccessNotification,
        setWarningNotification,
        setErrorNotification,
    }

    return <AppContext.Provider value={store}>{props.children}</AppContext.Provider>
}

export default AppStore
