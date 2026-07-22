variable "name" { type = string }
variable "subnet_ids" { type = list(string) }
variable "node_instance_types" { type = list(string) }
variable "desired_nodes" { type = number }
variable "endpoint_public_access" { type = bool }
variable "jenkins_deploy_role_arn" { type = string }
variable "deployment_namespaces" { type = list(string) }
variable "tags" { type = map(string) }
