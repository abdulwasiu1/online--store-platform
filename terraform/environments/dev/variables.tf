variable "aws_region" {
  type        = string
  description = "AWS Region for this environment."
}

variable "environment" {
  type        = string
  description = "Environment name: dev, staging, or production."
}

variable "vpc_cidr" { type = string }
variable "availability_zones" { type = list(string) }
variable "public_subnet_cidrs" { type = list(string) }
variable "private_subnet_cidrs" { type = list(string) }
variable "node_instance_types" { type = list(string) }
variable "desired_nodes" { type = number }
variable "endpoint_public_access" { type = bool }
variable "jenkins_deploy_role_arn" { type = string }
variable "database_instance_class" { type = string }
variable "multi_az" { type = bool }
variable "deletion_protection" { type = bool }
