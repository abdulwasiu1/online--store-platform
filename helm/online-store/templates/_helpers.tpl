{{- define "online-store.name" -}}
online-store
{{- end }}

{{- define "online-store.labels" -}}
app.kubernetes.io/name: {{ include "online-store.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

